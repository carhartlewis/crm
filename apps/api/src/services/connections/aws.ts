import { createHash } from "node:crypto";

/**
 * The `aws-role` connect method (spec 9.1.3), ported from comp-neo (`packages/vendor/src/
 * aws-template.ts`, `aws-role-script.ts`, `packages/cloud-scans/src/aws-roles.ts` and the external
 * id check of `packages/contracts/src/workspace/cloud-scanning.ts`).
 *
 * `start` makes an external id from 32 random bytes; a person never chooses it. The member creates
 * the role `CompAI-VendorAccess-<sha256(externalId)[0:32]>` with the CloudFormation quick-create
 * link or the CloudShell script. It trusts the API's AWS principal only with that external id,
 * lasts at most an hour per session, and reads with `SecurityAudit`, `ViewOnlyAccess` and the
 * Prowler 5.44.0 additions. Before `complete` saves it, the API assumes it with the external id,
 * calls `GetCallerIdentity`, checks that a random external id is refused, and refuses Comp AI's own
 * accounts.
 */

/** Prefix of every role a vendor connection uses. */
export const VENDOR_AWS_ROLE_NAME = "CompAI-VendorAccess";

/** The longest session the role allows. */
export const ROLE_MAX_SESSION_SECONDS = 3600;

const EXTERNAL_ID = /^[A-Za-z0-9_-]{32,128}$/;

const PRINCIPAL_ARN = /^arn:aws:iam::\d{12}:(?:role|user)\/[A-Za-z0-9_+=,.@/-]+$/;

export const AWS_ROLE_ARN =
  /^arn:aws:iam::\d{12}:role\/(?:[A-Za-z0-9+=,.@_-]+\/)*[A-Za-z0-9+=,.@_-]+$/;

/** A new external id: 32 random bytes, base64url (43 characters). */
export function newExternalId() {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
}

/** Stable for a setup retry; a new setup cannot overwrite another connection's trust. */
export function vendorAwsRoleName(externalId: string) {
  if (!EXTERNAL_ID.test(externalId)) throw new Error("The External ID is not valid.");

  return `${VENDOR_AWS_ROLE_NAME}-${createHash("sha256").update(externalId).digest("hex").slice(0, 32)}`;
}

export const VENDOR_AWS_MANAGED_POLICIES = [
  "arn:aws:iam::aws:policy/SecurityAudit",
  "arn:aws:iam::aws:policy/job-function/ViewOnlyAccess",
] as const;

/** Prowler 5.44.0's `permissions/prowler-additions-policy.json`, as reviewed. */
const PROWLER_ADDITIONS = [
  {
    actions: [
      "account:Get*",
      "amplify:ListApps",
      "amplify:ListBranches",
      "appstream:Describe*",
      "appstream:List*",
      "backup:List*",
      "backup:Get*",
      "bedrock:List*",
      "bedrock:Get*",
      "cloudtrail:GetInsightSelectors",
      "codeartifact:List*",
      "codebuild:BatchGet*",
      "codebuild:ListReportGroups",
      "cognito-idp:GetUserPoolMfaConfig",
      "datapipeline:DescribePipelines",
      "datapipeline:GetPipelineDefinition",
      "datapipeline:ListPipelines",
      "dlm:Get*",
      "drs:Describe*",
      "ds:Get*",
      "ds:Describe*",
      "ds:List*",
      "dynamodb:GetResourcePolicy",
      "ec2:GetEbsEncryptionByDefault",
      "ec2:GetSnapshotBlockPublicAccessState",
      "ec2:GetInstanceMetadataDefaults",
      "ecr:Describe*",
      "ecr:GetRegistryScanningConfiguration",
      "ecr:BatchGetImage",
      "ecr:GetDownloadUrlForLayer",
      "elasticfilesystem:DescribeBackupPolicy",
      "glue:GetConnections",
      "glue:GetSecurityConfiguration*",
      "glue:SearchTables",
      "glue:GetMLTransforms",
      "inspector2:BatchGetFindingDetails",
      "lambda:GetFunction*",
      "lambda:GetLayerVersion",
      "logs:FilterLogEvents",
      "lightsail:GetRelationalDatabases",
      "macie2:GetMacieSession",
      "macie2:GetAutomatedDiscoveryConfiguration",
      "rolesanywhere:ListProfiles",
      "rolesanywhere:ListTagsForResource",
      "rolesanywhere:ListTrustAnchors",
      "s3:GetAccountPublicAccessBlock",
      "s3:GetObjectAcl",
      "s3:ListBucket",
      "shield:DescribeProtection",
      "shield:GetSubscriptionState",
      "securityhub:GetFindings",
      "servicecatalog:Describe*",
      "servicecatalog:List*",
      "ssm:GetDocument",
      "ssm-incidents:List*",
      "states:ListTagsForResource",
      "support:Describe*",
      "tag:GetTagKeys",
      "wellarchitected:List*",
    ],
    resources: ["*"],
  },
  {
    actions: ["apigateway:GET"],
    resources: [
      "arn:*:apigateway:*::/restapis/*",
      "arn:*:apigateway:*::/apis/*",
      "arn:*:apigateway:*::/domainnames",
      "arn:*:apigateway:*::/domainnames/*",
    ],
  },
] as const;

export function vendorAwsAdditionsPolicy() {
  return {
    Version: "2012-10-17",
    Statement: PROWLER_ADDITIONS.map((statement, index) => ({
      Sid: `CompAIScanRead${index + 1}`,
      Effect: "Allow",
      Action: statement.actions,
      Resource: statement.resources,
    })),
  };
}

function trustPolicy(principalArn: string, externalId: string) {
  return {
    Version: "2012-10-17",
    Statement: [
      {
        Effect: "Allow",
        Principal: { AWS: principalArn },
        Action: "sts:AssumeRole",
        Condition: { StringEquals: { "sts:ExternalId": externalId } },
      },
    ],
  };
}

/** The shared template: the setup's values are its parameters, so it holds no customer data. */
export function vendorAwsTemplate() {
  return {
    AWSTemplateFormatVersion: "2010-09-09",
    Description: "Create the read-only role used by a Comp AI AWS connection.",
    Parameters: {
      RoleName: {
        Type: "String",
        AllowedPattern: `${VENDOR_AWS_ROLE_NAME}-[a-f0-9]{32}`,
        Description: "The role name supplied by your Comp AI connection setup.",
      },
      ExternalId: {
        Type: "String",
        AllowedPattern: "[A-Za-z0-9_-]{32,128}",
        Description: "The External ID supplied by your Comp AI connection setup.",
      },
      TrustedPrincipalArn: {
        Type: "String",
        AllowedPattern: "arn:aws:iam::[0-9]{12}:(role|user)/[A-Za-z0-9_+=,.@/-]+",
        Description: "The Comp AI principal allowed to assume this role.",
      },
    },
    Resources: {
      VendorRole: {
        Type: "AWS::IAM::Role",
        Properties: {
          RoleName: { Ref: "RoleName" },
          MaxSessionDuration: ROLE_MAX_SESSION_SECONDS,
          AssumeRolePolicyDocument: {
            Version: "2012-10-17",
            Statement: [
              {
                Effect: "Allow",
                Principal: { AWS: { Ref: "TrustedPrincipalArn" } },
                Action: "sts:AssumeRole",
                Condition: { StringEquals: { "sts:ExternalId": { Ref: "ExternalId" } } },
              },
            ],
          },
          ManagedPolicyArns: VENDOR_AWS_MANAGED_POLICIES,
          Policies: [{ PolicyName: "CompAIScanRead", PolicyDocument: vendorAwsAdditionsPolicy() }],
        },
      },
    },
    Outputs: {
      RoleArn: {
        Description: "Copy this Role ARN into Comp AI to verify the connection.",
        Value: { "Fn::GetAtt": ["VendorRole", "Arn"] },
      },
    },
  };
}

/**
 * The template as published: content-addressed, so a release stays bound to the permissions it
 * was reviewed with. Upload `body` to `key` in the template bucket.
 */
export function vendorAwsTemplateArtifact() {
  const body = `${JSON.stringify(vendorAwsTemplate(), null, 2)}\n`;
  const sha256 = createHash("sha256").update(body).digest("hex");

  return { body, sha256, key: `aws/vendor-access/${sha256}.json` };
}

/** The CloudFormation quick-create link for a setup. */
export function awsQuickCreateUrl(input: {
  readonly region: string;
  /** The template bucket's base URL, such as `https://<bucket>.s3.<region>.amazonaws.com`. */
  readonly templateBaseUrl: string;
  readonly externalId: string;
  readonly principalArn: string;
}) {
  const roleName = vendorAwsRoleName(input.externalId);
  const templateUrl = new URL(vendorAwsTemplateArtifact().key, `${input.templateBaseUrl}/`);

  const query = new URLSearchParams({
    templateURL: templateUrl.href,
    stackName: roleName,
    param_RoleName: roleName,
    param_ExternalId: input.externalId,
    param_TrustedPrincipalArn: input.principalArn,
  });

  return `https://${input.region}.console.aws.amazon.com/cloudformation/home?region=${input.region}#/stacks/quickcreate?${query}`;
}

/**
 * The CloudShell script that creates the role or makes it match, then prints its ARN. Every value
 * in it is a constant or a checked id, and each JSON document goes in through a quoted heredoc,
 * so the shell expands nothing in it. The subshell keeps `set -e` from closing CloudShell.
 */
export function vendorAwsRoleScript(input: {
  readonly externalId: string;
  readonly principalArn: string;
}) {
  const roleName = vendorAwsRoleName(input.externalId);

  if (!PRINCIPAL_ARN.test(input.principalArn))
    throw new Error("The trusted principal is not valid.");

  const trust = JSON.stringify(trustPolicy(input.principalArn, input.externalId), null, 2);
  const policy = JSON.stringify(vendorAwsAdditionsPolicy(), null, 2);
  const keep = VENDOR_AWS_MANAGED_POLICIES.join("|");

  const attach = VENDOR_AWS_MANAGED_POLICIES.map(
    (arn) => `aws iam attach-role-policy --role-name "$ROLE_NAME" --policy-arn ${arn}`,
  ).join("\n");

  return `#!/bin/bash
# Create the read-only role that Comp AI uses for this AWS connection.
# Run this in AWS CloudShell. You can run it again: it updates the role.
(
set -euo pipefail
export AWS_PAGER=""

WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT

ROLE_NAME="${roleName}"

cat > "$WORK_DIR/trust.json" <<'COMPAI_JSON'
${trust}
COMPAI_JSON

cat > "$WORK_DIR/policy.json" <<'COMPAI_JSON'
${policy}
COMPAI_JSON

if aws iam get-role --role-name "$ROLE_NAME" > /dev/null 2>&1; then
  echo "Updating IAM role $ROLE_NAME..."
  aws iam update-assume-role-policy --role-name "$ROLE_NAME" \\
    --policy-document "file://$WORK_DIR/trust.json"
  aws iam update-role --role-name "$ROLE_NAME" \\
    --max-session-duration ${ROLE_MAX_SESSION_SECONDS}
else
  echo "Creating IAM role $ROLE_NAME..."
  aws iam create-role --role-name "$ROLE_NAME" \\
    --max-session-duration ${ROLE_MAX_SESSION_SECONDS} \\
    --assume-role-policy-document "file://$WORK_DIR/trust.json" > /dev/null
fi

${attach}
aws iam put-role-policy --role-name "$ROLE_NAME" \\
  --policy-name CompAIScanRead \\
  --policy-document "file://$WORK_DIR/policy.json"

# Remove any policy this script did not set.
for POLICY_ARN in $(aws iam list-attached-role-policies --role-name "$ROLE_NAME" \\
  --query 'AttachedPolicies[].PolicyArn' --output text); do
  case "$POLICY_ARN" in
    ${keep}) ;;
    *) aws iam detach-role-policy --role-name "$ROLE_NAME" --policy-arn "$POLICY_ARN" ;;
  esac
done

for POLICY_NAME in $(aws iam list-role-policies --role-name "$ROLE_NAME" \\
  --query 'PolicyNames[]' --output text); do
  if [ "$POLICY_NAME" != "CompAIScanRead" ]; then
    aws iam delete-role-policy --role-name "$ROLE_NAME" --policy-name "$POLICY_NAME"
  fi
done

ROLE_ARN="$(aws iam get-role --role-name "$ROLE_NAME" --query 'Role.Arn' --output text)"

echo ""
echo "Done. Copy the role ARN into Comp AI."
echo "Role ARN: $ROLE_ARN"
)
`;
}

/** The 12-digit account id in a role ARN. */
export function accountIdOfRoleArn(arn: string) {
  return /^arn:aws:iam::(\d{12}):/.exec(arn)?.[1] ?? null;
}

/** Short-lived credentials from STS. Never log them, store them or send them to a model. */
export interface AwsCredentials {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly sessionToken: string;
  readonly expiresAt: Date;
}

/** Why a role is assumed: the session name says so in the customer's CloudTrail. */
export const SESSION_NAMES = {
  verify: "comp-connect-verify",
  scan: "comp-vendor-scan",
} as const;

/** STS with the API's own AWS principal (`createStsClient` in production, a fake in tests). */
export interface AwsSts {
  /** The principal customer roles trust; null when the API has no AWS identity. */
  readonly principalArn: string | null;
  /** Comp AI's own accounts: a role in one of them is never a customer's. */
  readonly platformAccountIds: readonly string[];
  /**
   * Null when AWS refused the role (it does not exist, does not trust Comp AI, or wants another
   * external id). Throws when AWS did not answer.
   */
  readonly assumeRole: (input: {
    readonly roleArn: string;
    readonly externalId: string;
    readonly sessionName: string;
    readonly durationSeconds: number;
    /** Session policies: a scan reads with no more than the role's read-only set. */
    readonly policy?: string;
    readonly policyArns?: readonly string[];
  }) => Promise<AwsCredentials | null>;
  readonly callerIdentity: (
    credentials: AwsCredentials,
  ) => Promise<{ readonly account: string; readonly arn: string }>;
}

const EXTERNAL_ID_CHECK = "compai-check-";

/** Whether AWS refuses the role with an external id that no setup gives out. */
async function requiresExternalId(sts: AwsSts, roleArn: string) {
  const other = await sts.assumeRole({
    roleArn,
    externalId: `${EXTERNAL_ID_CHECK}${crypto.randomUUID()}`,
    sessionName: SESSION_NAMES.verify,
    durationSeconds: 900,
  });

  return other === null;
}

/** Whether a role ARN can be a customer's: it names an account, and not one of Comp AI's. */
export function isCustomerRoleArn(arn: string, platformAccountIds: readonly string[]) {
  const account = accountIdOfRoleArn(arn);

  return AWS_ROLE_ARN.test(arn) && account !== null && !platformAccountIds.includes(account);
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
export async function verifyRole(
  sts: AwsSts,
  roleArn: string,
  externalId: string,
  options: { readonly attempts?: number; readonly sleep?: (ms: number) => Promise<void> } = {},
): Promise<RoleCheck> {
  const arn = roleArn.trim();

  if (!AWS_ROLE_ARN.test(arn) || arn.length > 2048) return { ok: false, reason: "invalid_arn" };

  if (!isCustomerRoleArn(arn, sts.platformAccountIds))
    return { ok: false, reason: "platform_account" };

  const attempts = options.attempts ?? 5;

  const sleep =
    options.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));

  let credentials: AwsCredentials | null = null;

  for (let attempt = 1; attempt <= attempts && !credentials; attempt += 1) {
    // oxlint-disable-next-line no-await-in-loop -- IAM needs a few seconds to propagate a new role.
    credentials = await sts.assumeRole({
      roleArn: arn,
      externalId,
      sessionName: SESSION_NAMES.verify,
      durationSeconds: 900,
    });

    // oxlint-disable-next-line no-await-in-loop -- as above.
    if (!credentials && attempt < attempts) await sleep(2000);
  }

  if (!credentials) return { ok: false, reason: "refused" };

  const identity = await sts.callerIdentity(credentials);

  if (identity.account !== accountIdOfRoleArn(arn)) return { ok: false, reason: "refused" };

  if (!(await requiresExternalId(sts, arn))) return { ok: false, reason: "no_external_id" };

  return { ok: true, accountId: identity.account };
}

/**
 * Credentials for one scan (spec 9.1.5): an hour, the session name `comp-vendor-scan`, and session
 * policies that keep it to the role's read-only set. Each use checks again that the role is a
 * customer's and requires its external id. Null when AWS refuses: the connection needs a reconnect.
 */
export async function assumeForScan(
  sts: AwsSts,
  roleArn: string,
  externalId: string,
): Promise<AwsCredentials | null> {
  if (!isCustomerRoleArn(roleArn, sts.platformAccountIds)) return null;

  const credentials = await sts.assumeRole({
    roleArn,
    externalId,
    sessionName: SESSION_NAMES.scan,
    durationSeconds: ROLE_MAX_SESSION_SECONDS,
    policy: JSON.stringify(vendorAwsAdditionsPolicy()),
    policyArns: VENDOR_AWS_MANAGED_POLICIES,
  });

  if (!credentials) return null;

  return (await requiresExternalId(sts, roleArn)) ? credentials : null;
}
