import type { FetchFn } from "@comp/integrations/oauth-client";
import { createHash, createHmac } from "node:crypto";
import { DateTime, Effect } from "effect";
import { StsUnavailable } from "../errors.ts";
import type { AwsCredentials, AwsStsService } from "./aws-sts.ts";

/**
 * STS over its query API, signed with Signature Version 4: `AssumeRole` with the API's own keys,
 * `GetCallerIdentity` with the assumed role's. The repository has no AWS SDK; these two calls are
 * all a connection needs.
 */

export interface StsConfig {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly sessionToken?: string | undefined;
  readonly region: string;
  /** The principal customer roles trust (a role or user of the API's account). */
  readonly principalArn: string;
  /** Comp AI's other AWS accounts; the principal's own account is always refused too. */
  readonly otherAccountIds?: readonly string[];
  readonly fetch?: FetchFn;
}

const noAnswer = (message = "AWS did not answer. Try again in a minute.") =>
  new StsUnavailable({ message });

// AWS answers with these while a role does not exist, does not trust us or wants another id.
const REFUSED = new Set(["AccessDenied", "AccessDeniedException"]);

const sha256 = (data: string) => createHash("sha256").update(data).digest("hex");

const hmac = (key: string | Buffer, data: string) =>
  createHmac("sha256", key).update(data).digest();

const amzDate = (time: Date) =>
  time
    .toISOString()
    .replaceAll(/[-:]/g, "")
    .replace(/\.\d{3}/, "");

/** The headers of one signed STS request: content type, date, token and `Authorization`. */
export function signStsRequest(input: {
  readonly host: string;
  readonly region: string;
  readonly body: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly sessionToken?: string | undefined;
  readonly now: Date;
}) {
  const date = amzDate(input.now);
  const day = date.slice(0, 8);

  const signed: [string, string][] = [
    ["content-type", "application/x-www-form-urlencoded; charset=utf-8"],
    ["host", input.host],
    ["x-amz-date", date],
  ];

  if (input.sessionToken) signed.push(["x-amz-security-token", input.sessionToken]);

  const signedHeaders = signed.map(([name]) => name).join(";");

  const canonical = [
    "POST",
    "/",
    "",
    ...signed.map(([name, value]) => `${name}:${value}`),
    "",
    signedHeaders,
    sha256(input.body),
  ].join("\n");

  const scope = `${day}/${input.region}/sts/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", date, scope, sha256(canonical)].join("\n");

  const key = hmac(
    hmac(hmac(hmac(`AWS4${input.secretAccessKey}`, day), input.region), "sts"),
    "aws4_request",
  );

  const signature = createHmac("sha256", key).update(toSign).digest("hex");

  // `fetch` sets the host itself, from the URL.
  const headers = new Headers(signed.filter(([name]) => name !== "host"));

  headers.set(
    "authorization",
    `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  );

  return headers;
}

/** The text of the first `<tag>` in an STS answer; STS values are plain text with entities. */
function tagText(xml: string, tag: string) {
  const match = new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(xml);

  return match?.[1]
    ?.replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

const accountOf = (arn: string) => /^arn:aws:(?:iam|sts)::(\d{12}):/.exec(arn)?.[1] ?? null;

/** Signing keys: the API's own, or an assumed role's. */
interface StsKeys {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly sessionToken?: string | undefined;
}

export function createStsClient(config: StsConfig): AwsStsService {
  const fetchFn = config.fetch ?? fetch;
  const host = `sts.${config.region}.amazonaws.com`;
  const own = accountOf(config.principalArn);

  /** One signed call: AWS's status and XML answer; no answer at all is `StsUnavailable`. */
  const call = Effect.fnUntraced(function* (params: URLSearchParams, keys: StsKeys) {
    params.set("Version", "2011-06-15");

    const body = params.toString();
    const now = yield* DateTime.nowAsDate;
    const headers = signStsRequest({ host, region: config.region, body, ...keys, now });

    return yield* Effect.tryPromise({
      try: async (signal) => {
        const response = await fetchFn(`https://${host}/`, {
          method: "POST",
          headers,
          body,
          signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
        });

        return { ok: response.ok, xml: await response.text() };
      },
      catch: () => noAnswer(),
    });
  });

  return {
    principalArn: config.principalArn,
    platformAccountIds: [...(own ? [own] : []), ...(config.otherAccountIds ?? [])],

    assumeRole: Effect.fnUntraced(function* (input) {
      const params = new URLSearchParams({
        Action: "AssumeRole",
        RoleArn: input.roleArn,
        ExternalId: input.externalId,
        RoleSessionName: input.sessionName,
        DurationSeconds: String(input.durationSeconds),
      });

      if (input.policy) params.set("Policy", input.policy);

      for (const [index, arn] of (input.policyArns ?? []).entries())
        params.set(`PolicyArns.member.${index + 1}.arn`, arn);

      const answer = yield* call(params, config);

      if (!answer.ok) {
        if (REFUSED.has(tagText(answer.xml, "Code") ?? "")) return null;

        return yield* noAnswer();
      }

      const accessKeyId = tagText(answer.xml, "AccessKeyId");
      const secretAccessKey = tagText(answer.xml, "SecretAccessKey");
      const sessionToken = tagText(answer.xml, "SessionToken");
      const expiration = tagText(answer.xml, "Expiration");

      if (!accessKeyId || !secretAccessKey || !sessionToken || !expiration) return null;

      const credentials: AwsCredentials = {
        accessKeyId,
        secretAccessKey,
        sessionToken,
        expiresAt: new Date(expiration),
      };

      return credentials;
    }),

    callerIdentity: Effect.fnUntraced(function* (credentials: AwsCredentials) {
      const answer = yield* call(new URLSearchParams({ Action: "GetCallerIdentity" }), credentials);

      const account = tagText(answer.xml, "Account");
      const arn = tagText(answer.xml, "Arn");

      if (!answer.ok || !account || !arn) return yield* noAnswer("AWS did not answer.");

      return { account, arn };
    }),
  };
}

const notSetUp = () => Effect.fail(noAnswer("AWS connections are not set up for Comp AI yet."));

/** The STS of an API without AWS keys: every connect refuses with a clear message. */
export const unconfiguredSts: AwsStsService = {
  principalArn: null,
  platformAccountIds: [],
  assumeRole: notSetUp,
  callerIdentity: notSetUp,
};
