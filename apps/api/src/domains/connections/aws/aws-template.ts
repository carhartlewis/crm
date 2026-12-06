import { createHash } from "node:crypto";

/**
 * The `aws-role` connect method (spec 9.1.3), ported from comp-neo (`packages/vendor/src/
 * aws-template.ts`, `aws-role-script.ts`, `packages/cloud-scans/src/aws-roles.ts` and the external
 * id check of `packages/contracts/src/workspace/cloud-scanning.ts`). This file holds the role's
 * name, policies and CloudFormation template; `aws-role-script.ts` the CloudShell script, and
 * `aws-roles.ts` the checks against STS.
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
