import { describe, expect, test } from "bun:test";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { StsUnavailable } from "../errors.ts";
import { fakeSts } from "../testing.ts";
import { vendorAwsRoleScript } from "./aws-role-script.ts";
import { assumeForScan, verifyRole } from "./aws-roles.ts";
import type { AssumeRoleInput } from "./aws-sts.ts";
import { createStsClient, signStsRequest } from "./aws-sts-adapter.ts";
import {
  awsQuickCreateUrl,
  newExternalId,
  VENDOR_AWS_MANAGED_POLICIES,
  vendorAwsRoleName,
  vendorAwsTemplate,
  vendorAwsTemplateArtifact,
} from "./aws-template.ts";

const PRINCIPAL = "arn:aws:iam::999999999999:role/comp-api";
const ROLE = "arn:aws:iam::123456789012:role/CompAI-VendorAccess-x";

/** Runs an effect on a test clock at 2026-12-03 10:00 UTC, letting a minute of waits pass. */
const run = <A, E>(effect: Effect.Effect<A, E>) =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-12-03T10:00:00Z"));

      const fiber = yield* Effect.forkChild(effect);

      yield* TestClock.adjust("1 minute");

      return yield* Fiber.join(fiber);
    }).pipe(Effect.provide(TestClock.layer())),
  );

describe("the aws-role setup (spec 9.1.3)", () => {
  test("an external id is 32 random bytes, and names its role", () => {
    const first = newExternalId();

    expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(newExternalId()).not.toBe(first);
    expect(vendorAwsRoleName(first)).toMatch(/^CompAI-VendorAccess-[a-f0-9]{32}$/);
    expect(vendorAwsRoleName(first)).toBe(vendorAwsRoleName(first));
    expect(() => vendorAwsRoleName("short")).toThrow();
  });

  test("the template trusts the principal only with the external id, for an hour, read-only", () => {
    const role = vendorAwsTemplate().Resources.VendorRole.Properties;

    expect(role.MaxSessionDuration).toBe(3600);
    expect(role.ManagedPolicyArns).toEqual(VENDOR_AWS_MANAGED_POLICIES);
    expect(JSON.stringify(role.AssumeRolePolicyDocument)).toContain("sts:ExternalId");
    expect(JSON.stringify(role.Policies)).toContain("s3:GetAccountPublicAccessBlock");
    expect(vendorAwsTemplateArtifact().key).toMatch(/^aws\/vendor-access\/[a-f0-9]{64}\.json$/);
  });

  test("the quick-create link and the script carry the setup's values", () => {
    const externalId = newExternalId();

    const url = new URL(
      awsQuickCreateUrl({
        region: "eu-west-1",
        templateBaseUrl: "https://templates.example",
        externalId,
        principalArn: PRINCIPAL,
      }),
    );

    const query = new URLSearchParams(url.hash.split("?")[1]);

    expect(url.hostname).toBe("eu-west-1.console.aws.amazon.com");
    expect(query.get("param_ExternalId")).toBe(externalId);
    expect(query.get("param_TrustedPrincipalArn")).toBe(PRINCIPAL);
    expect(query.get("templateURL")).toBe(
      `https://templates.example/${vendorAwsTemplateArtifact().key}`,
    );

    const script = vendorAwsRoleScript({ externalId, principalArn: PRINCIPAL });

    expect(script).toContain(`ROLE_NAME="${vendorAwsRoleName(externalId)}"`);
    expect(script).toContain("--max-session-duration 3600");
    expect(script).toContain("<<'COMPAI_JSON'");
    expect(() => vendorAwsRoleScript({ externalId, principalArn: "$(rm -rf /)" })).toThrow();
  });
});

describe("verifyRole", () => {
  test("accepts a role that requires its external id, with its account", async () => {
    const externalId = newExternalId();
    const sts = fakeSts([{ arn: ROLE, externalId }]);

    expect(await run(verifyRole(sts, ROLE, externalId))).toEqual({
      ok: true,
      accountId: "123456789012",
    });
    expect(sts.assumed).toEqual([`comp-connect-verify:${ROLE}`]);
  });

  test("refuses a role that AWS gives with any external id", async () => {
    const externalId = newExternalId();
    const sts = fakeSts([{ arn: ROLE, externalId, requiresExternalId: false }]);

    expect(await run(verifyRole(sts, ROLE, externalId))).toEqual({
      ok: false,
      reason: "no_external_id",
    });
  });

  test("refuses a platform account, a malformed ARN and a refused role", async () => {
    const externalId = newExternalId();
    const platform = "arn:aws:iam::999999999999:role/CompAI-VendorAccess-x";
    const other = "arn:aws:iam::111111111111:role/CompAI-VendorAccess-x";

    const sts = fakeSts(
      [
        { arn: platform, externalId },
        { arn: other, externalId },
      ],
      {
        platformAccountIds: ["999999999999", "111111111111"],
      },
    );

    expect(await run(verifyRole(sts, platform, externalId))).toEqual({
      ok: false,
      reason: "platform_account",
    });
    expect(await run(verifyRole(sts, other, externalId))).toEqual({
      ok: false,
      reason: "platform_account",
    });
    expect(await run(verifyRole(sts, "arn:aws:iam::12:user/x", externalId))).toEqual({
      ok: false,
      reason: "invalid_arn",
    });
    expect(sts.assumed).toEqual([]);

    const refusing = fakeSts([]);
    let tries = 0;

    expect(
      await run(
        verifyRole(
          {
            ...refusing,
            assumeRole: (input) => {
              tries += 1;

              return refusing.assumeRole(input);
            },
          },
          ROLE,
          externalId,
        ),
      ),
    ).toEqual({ ok: false, reason: "refused" });
    // A new role gets a few tries, 2 s apart, while IAM propagates it.
    expect(tries).toBe(5);
  });

  test("a scan assumes for an hour with read-only session policies, and checks the id again", async () => {
    const externalId = newExternalId();

    const calls: AssumeRoleInput[] = [];

    const sts = fakeSts([{ arn: ROLE, externalId }]);

    const credentials = await run(
      assumeForScan(
        {
          ...sts,
          assumeRole: (input) => {
            calls.push(input);

            return sts.assumeRole(input);
          },
        },
        ROLE,
        externalId,
      ),
    );

    expect(credentials).not.toBeNull();
    expect(calls[0]).toMatchObject({
      sessionName: "comp-vendor-scan",
      durationSeconds: 3600,
      policyArns: VENDOR_AWS_MANAGED_POLICIES,
    });
    expect(calls).toHaveLength(2);

    const loose = fakeSts([{ arn: ROLE, externalId, requiresExternalId: false }]);

    expect(await run(assumeForScan(loose, ROLE, externalId))).toBeNull();
  });
});

const xml = (body: string, status = 200) => new Response(body, { status });

describe("the STS client", () => {
  test("signs AssumeRole with SigV4 and reads the credentials", async () => {
    const requests: Request[] = [];

    const sts = createStsClient({
      accessKeyId: "AKIDEXAMPLE",
      secretAccessKey: "secret",
      region: "us-east-1",
      principalArn: PRINCIPAL,
      otherAccountIds: ["111111111111"],
      fetch: async (input, init) => {
        requests.push(new Request(input instanceof Request ? input.url : String(input), init));

        return xml(
          "<AssumeRoleResponse><AssumeRoleResult><Credentials><AccessKeyId>ASIA1</AccessKeyId><SecretAccessKey>s&amp;1</SecretAccessKey><SessionToken>t1</SessionToken><Expiration>2026-12-03T11:00:00Z</Expiration></Credentials></AssumeRoleResult></AssumeRoleResponse>",
        );
      },
    });

    expect(sts.platformAccountIds).toEqual(["999999999999", "111111111111"]);

    const credentials = await run(
      sts.assumeRole({
        roleArn: ROLE,
        externalId: "ext",
        sessionName: "comp-connect-verify",
        durationSeconds: 900,
        policyArns: ["arn:aws:iam::aws:policy/SecurityAudit"],
      }),
    );

    expect(credentials).toEqual({
      accessKeyId: "ASIA1",
      secretAccessKey: "s&1",
      sessionToken: "t1",
      expiresAt: new Date("2026-12-03T11:00:00Z"),
    });

    const [request] = requests;
    const body = new URLSearchParams(await request?.text());

    expect(request?.url).toBe("https://sts.us-east-1.amazonaws.com/");
    expect(body.get("Action")).toBe("AssumeRole");
    expect(body.get("ExternalId")).toBe("ext");
    expect(body.get("PolicyArns.member.1.arn")).toBe("arn:aws:iam::aws:policy/SecurityAudit");
    expect(request?.headers.get("authorization")).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/20261203\/us-east-1\/sts\/aws4_request, SignedHeaders=content-type;host;x-amz-date, Signature=[a-f0-9]{64}$/,
    );
    expect(request?.headers.get("x-amz-date")).toBe("20261203T100000Z");
  });

  test("a refused role is null; another failure throws without AWS's text", async () => {
    const answer = { body: "", status: 403 };

    const sts = createStsClient({
      accessKeyId: "AKID",
      secretAccessKey: "secret",
      region: "us-east-1",
      principalArn: PRINCIPAL,
      fetch: async () => xml(answer.body, answer.status),
    });

    const input = { roleArn: ROLE, externalId: "x", sessionName: "s", durationSeconds: 900 };

    answer.body =
      "<ErrorResponse><Error><Type>Sender</Type><Code>AccessDenied</Code><Message>arn:aws:iam::123456789012 secret detail</Message></Error></ErrorResponse>";
    expect(await run(sts.assumeRole(input))).toBeNull();

    answer.status = 500;
    answer.body = "<ErrorResponse><Error><Code>InternalFailure</Code></Error></ErrorResponse>";

    const error = await run(Effect.flip(sts.assumeRole(input)));

    expect(error).toBeInstanceOf(StsUnavailable);
    expect(String(error)).not.toContain("InternalFailure");
  });

  test("a session token is signed", () => {
    const headers = signStsRequest({
      host: "sts.us-east-1.amazonaws.com",
      region: "us-east-1",
      body: "Action=GetCallerIdentity&Version=2011-06-15",
      accessKeyId: "ASIA",
      secretAccessKey: "s",
      sessionToken: "token",
      now: new Date("2026-12-03T10:00:00Z"),
    });

    expect(headers.get("x-amz-security-token")).toBe("token");
    expect(headers.get("authorization")).toContain(
      "SignedHeaders=content-type;host;x-amz-date;x-amz-security-token",
    );
  });
});
