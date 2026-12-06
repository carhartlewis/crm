import { Context, Effect, Layer, Option, Redacted } from "effect";
import { ConnectionsConfig } from "../config.ts";
import type { StsUnavailable } from "../errors.ts";
import { createStsClient, unconfiguredSts } from "./aws-sts-adapter.ts";

/** Short-lived credentials from STS. Never log them, store them or send them to a model. */
export interface AwsCredentials {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly sessionToken: string;
  readonly expiresAt: Date;
}

export interface AssumeRoleInput {
  readonly roleArn: string;
  readonly externalId: string;
  readonly sessionName: string;
  readonly durationSeconds: number;
  /** Session policies: a scan reads with no more than the role's read-only set. */
  readonly policy?: string;
  readonly policyArns?: readonly string[];
}

/** STS with the API's own AWS principal. */
export interface AwsStsService {
  /** The principal customer roles trust; null when the API has no AWS identity. */
  readonly principalArn: string | null;
  /** Comp AI's own accounts: a role in one of them is never a customer's. */
  readonly platformAccountIds: readonly string[];
  /**
   * Null when AWS refused the role (it does not exist, does not trust Comp AI, or wants another
   * external id). Fails when AWS did not answer.
   */
  readonly assumeRole: (
    input: AssumeRoleInput,
  ) => Effect.Effect<AwsCredentials | null, StsUnavailable>;
  readonly callerIdentity: (
    credentials: AwsCredentials,
  ) => Effect.Effect<{ readonly account: string; readonly arn: string }, StsUnavailable>;
}

/** The port to STS: `aws-sts-adapter.ts` in the app, `fakeSts` (`testing.ts`) in tests. */
export class AwsSts extends Context.Service<AwsSts, AwsStsService>()(
  "@comp/api/connections/AwsSts",
) {
  /** STS with `COMP_AWS_*`; without them every AWS connect refuses with "not set up". */
  static readonly layer = Layer.effect(
    AwsSts,
    Effect.gen(function* () {
      const { aws } = yield* ConnectionsConfig;

      return Option.match(aws, {
        onSome: (config) =>
          createStsClient({
            accessKeyId: config.accessKeyId,
            secretAccessKey: Redacted.value(config.secretAccessKey),
            region: config.region,
            principalArn: config.principalArn,
            otherAccountIds: config.otherAccountIds,
          }),
        onNone: () => unconfiguredSts,
      });
    }),
  );
}
