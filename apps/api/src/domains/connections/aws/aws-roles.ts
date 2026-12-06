import { isAwsRoleArn } from "@comp/integrations";
import { Effect } from "effect";
import type { StsUnavailable } from "../errors.ts";
import type { AwsCredentials, AwsStsService } from "./aws-sts.ts";
import {
  ROLE_MAX_SESSION_SECONDS,
  VENDOR_AWS_MANAGED_POLICIES,
  vendorAwsAdditionsPolicy,
} from "./aws-template.ts";

/**
 * The checks of an `aws-role` connection's role against STS (spec 9.1.3, 9.1.5): before a connect
 * saves it, and before each scan assumes it.
 */

/** The 12-digit account id in a role ARN. */
export function accountIdOfRoleArn(arn: string) {
  return /^arn:aws:iam::(\d{12}):/.exec(arn)?.[1] ?? null;
}

/** Why a role is assumed: the session name says so in the customer's CloudTrail. */
export const SESSION_NAMES = {
  verify: "comp-connect-verify",
  scan: "comp-vendor-scan",
} as const;

const EXTERNAL_ID_CHECK = "compai-check-";

/** How long a new role may take to propagate in IAM: this many tries, 2 s apart. */
const VERIFY_ATTEMPTS = 5;

/** Whether AWS refuses the role with an external id that no setup gives out. */
const requiresExternalId = Effect.fnUntraced(function* (sts: AwsStsService, roleArn: string) {
  const other = yield* sts.assumeRole({
    roleArn,
    externalId: `${EXTERNAL_ID_CHECK}${crypto.randomUUID()}`,
    sessionName: SESSION_NAMES.verify,
    durationSeconds: 900,
  });

  return other === null;
});

/** Whether a role ARN can be a customer's: it names an account, and not one of Comp AI's. */
export function isCustomerRoleArn(arn: string, platformAccountIds: readonly string[]) {
  const account = accountIdOfRoleArn(arn);

  return isAwsRoleArn(arn) && account !== null && !platformAccountIds.includes(account);
}

export type RoleCheck =
  | { readonly ok: true; readonly accountId: string }
  | {
      readonly ok: false;
      readonly reason: "invalid_arn" | "platform_account" | "refused" | "no_external_id";
    };

/** The words a member sees for a refused role. */
export const ROLE_CHECK_MESSAGES = {
  invalid_arn: "Enter a role ARN, such as arn:aws:iam::123456789012:role/CompAI-VendorAccess-….",
  platform_account: "That role is in a Comp AI account. Use a role in your own AWS account.",
  refused:
    "AWS refused the role. Check that the stack or script finished, and that you pasted the role ARN it printed.",
  no_external_id:
    "The role trusts Comp AI without the External ID. Create it again with the link or the script from this setup.",
} as const;

/**
 * Checks a role before a connection saves it: not in Comp AI's own accounts, AWS gives it with the
 * setup's external id (tried a few times while a new role propagates), `GetCallerIdentity` answers
 * from the role's own account, and AWS refuses it with a random external id.
 */
export const verifyRole = Effect.fnUntraced(function* (
  sts: AwsStsService,
  roleArn: string,
  externalId: string,
): Effect.fn.Return<RoleCheck, StsUnavailable> {
  const arn = roleArn.trim();

  if (!isAwsRoleArn(arn)) return { ok: false, reason: "invalid_arn" };

  if (!isCustomerRoleArn(arn, sts.platformAccountIds))
    return { ok: false, reason: "platform_account" };

  let credentials: AwsCredentials | null = null;

  for (let attempt = 1; attempt <= VERIFY_ATTEMPTS && !credentials; attempt += 1) {
    credentials = yield* sts.assumeRole({
      roleArn: arn,
      externalId,
      sessionName: SESSION_NAMES.verify,
      durationSeconds: 900,
    });

    // IAM needs a few seconds to propagate a new role.
    if (!credentials && attempt < VERIFY_ATTEMPTS) yield* Effect.sleep("2 seconds");
  }

  if (!credentials) return { ok: false, reason: "refused" };

  const identity = yield* sts.callerIdentity(credentials);

  if (identity.account !== accountIdOfRoleArn(arn)) return { ok: false, reason: "refused" };

  if (!(yield* requiresExternalId(sts, arn))) return { ok: false, reason: "no_external_id" };

  return { ok: true, accountId: identity.account };
});

/**
 * Credentials for one scan (spec 9.1.5): an hour, the session name `comp-vendor-scan`, and session
 * policies that keep it to the role's read-only set. Each use checks again that the role is a
 * customer's and requires its external id. Null when AWS refuses: the connection needs a reconnect.
 */
export const assumeForScan = Effect.fnUntraced(function* (
  sts: AwsStsService,
  roleArn: string,
  externalId: string,
): Effect.fn.Return<AwsCredentials | null, StsUnavailable> {
  if (!isCustomerRoleArn(roleArn, sts.platformAccountIds)) return null;

  const credentials = yield* sts.assumeRole({
    roleArn,
    externalId,
    sessionName: SESSION_NAMES.scan,
    durationSeconds: ROLE_MAX_SESSION_SECONDS,
    policy: JSON.stringify(vendorAwsAdditionsPolicy()),
    policyArns: VENDOR_AWS_MANAGED_POLICIES,
  });

  if (!credentials) return null;

  return (yield* requiresExternalId(sts, roleArn)) ? credentials : null;
});
