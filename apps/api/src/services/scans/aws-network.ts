/**
 * The hosts an AWS scan may reach (spec 9.1.5), ported from comp-neo's `aws-full-profile.ts`
 * (`awsFullNetwork`) and its reviewed operation manifest for Prowler 5.44.0: the exact service
 * host of each operation the checks call, in each region it runs in, with no wildcard. A
 * `target` service runs in every scanned region; a control-plane service only in `us-east-1`
 * (`control-east`) or `us-west-2` (`control-west`). Every other host is denied.
 */

type RegionClass = "target" | "enabled" | "control-east" | "control-west";

const AWS_REGION = /^[a-z]{2}(-[a-z]+)+-\d$/;

/** An AWS region name such as `eu-central-1`. */
export const isAwsRegion = (region: string) => AWS_REGION.test(region);

/** The commercial regions Prowler 5.44.0 knows; a connection scans the ones it names. */
export const AWS_COMMERCIAL_REGIONS = [
  "af-south-1",
  "ap-east-1",
  "ap-east-2",
  "ap-northeast-1",
  "ap-northeast-2",
  "ap-northeast-3",
  "ap-south-1",
  "ap-south-2",
  "ap-southeast-1",
  "ap-southeast-2",
  "ap-southeast-3",
  "ap-southeast-4",
  "ap-southeast-5",
  "ap-southeast-6",
  "ap-southeast-7",
  "ca-central-1",
  "ca-west-1",
  "eu-central-1",
  "eu-central-2",
  "eu-north-1",
  "eu-south-1",
  "eu-south-2",
  "eu-west-1",
  "eu-west-2",
  "eu-west-3",
  "il-central-1",
  "me-central-1",
  "me-south-1",
  "mx-central-1",
  "sa-east-1",
  "us-east-1",
  "us-east-2",
  "us-west-1",
  "us-west-2",
] as const;

const ENDPOINTS = {
  accessanalyzer: { host: "access-analyzer.{region}.amazonaws.com", regions: ["target"] },
  account: { host: "account.us-east-1.amazonaws.com", regions: ["control-east"] },
  acm: { host: "acm.{region}.amazonaws.com", regions: ["target"] },
  "acm-pca": { host: "acm-pca.{region}.amazonaws.com", regions: ["target"] },
  amplify: { host: "amplify.{region}.amazonaws.com", regions: ["target"] },
  apigateway: { host: "apigateway.{region}.amazonaws.com", regions: ["target"] },
  apigatewayv2: { host: "apigateway.{region}.amazonaws.com", regions: ["target"] },
  "application-autoscaling": {
    host: "application-autoscaling.{region}.amazonaws.com",
    regions: ["target"],
  },
  appstream: { host: "appstream2.{region}.amazonaws.com", regions: ["target"] },
  appsync: { host: "appsync.{region}.amazonaws.com", regions: ["target"] },
  athena: { host: "athena.{region}.amazonaws.com", regions: ["target"] },
  autoscaling: { host: "autoscaling.{region}.amazonaws.com", regions: ["target"] },
  backup: { host: "backup.{region}.amazonaws.com", regions: ["target"] },
  batch: { host: "batch.{region}.amazonaws.com", regions: ["target"] },
  bedrock: { host: "bedrock.{region}.amazonaws.com", regions: ["target"] },
  "bedrock-agent": { host: "bedrock-agent.{region}.amazonaws.com", regions: ["target"] },
  cloudformation: { host: "cloudformation.{region}.amazonaws.com", regions: ["target"] },
  cloudfront: { host: "cloudfront.amazonaws.com", regions: ["control-east"] },
  cloudtrail: { host: "cloudtrail.{region}.amazonaws.com", regions: ["target"] },
  cloudwatch: { host: "monitoring.{region}.amazonaws.com", regions: ["target"] },
  codeartifact: { host: "codeartifact.{region}.amazonaws.com", regions: ["target"] },
  codebuild: { host: "codebuild.{region}.amazonaws.com", regions: ["target"] },
  codecommit: { host: "codecommit.{region}.amazonaws.com", regions: ["target"] },
  codepipeline: { host: "codepipeline.{region}.amazonaws.com", regions: ["target"] },
  "cognito-identity": { host: "cognito-identity.{region}.amazonaws.com", regions: ["target"] },
  "cognito-idp": { host: "cognito-idp.{region}.amazonaws.com", regions: ["target"] },
  config: { host: "config.{region}.amazonaws.com", regions: ["target"] },
  datapipeline: { host: "datapipeline.{region}.amazonaws.com", regions: ["target"] },
  datasync: { host: "datasync.{region}.amazonaws.com", regions: ["target"] },
  dax: { host: "dax.{region}.amazonaws.com", regions: ["target"] },
  directconnect: { host: "directconnect.{region}.amazonaws.com", regions: ["target"] },
  dlm: { host: "dlm.{region}.amazonaws.com", regions: ["target"] },
  dms: { host: "dms.{region}.amazonaws.com", regions: ["target"] },
  docdb: { host: "rds.{region}.amazonaws.com", regions: ["target"] },
  drs: { host: "drs.{region}.amazonaws.com", regions: ["target"] },
  ds: { host: "ds.{region}.amazonaws.com", regions: ["target"] },
  dynamodb: { host: "dynamodb.{region}.amazonaws.com", regions: ["target"] },
  ec2: { host: "ec2.{region}.amazonaws.com", regions: ["enabled", "target"] },
  ecr: { host: "api.ecr.{region}.amazonaws.com", regions: ["target"] },
  ecs: { host: "ecs.{region}.amazonaws.com", regions: ["target"] },
  efs: { host: "elasticfilesystem.{region}.amazonaws.com", regions: ["target"] },
  eks: { host: "eks.{region}.amazonaws.com", regions: ["target"] },
  elasticache: { host: "elasticache.{region}.amazonaws.com", regions: ["target"] },
  elasticbeanstalk: { host: "elasticbeanstalk.{region}.amazonaws.com", regions: ["target"] },
  elb: { host: "elasticloadbalancing.{region}.amazonaws.com", regions: ["enabled", "target"] },
  elbv2: { host: "elasticloadbalancing.{region}.amazonaws.com", regions: ["enabled", "target"] },
  emr: { host: "elasticmapreduce.{region}.amazonaws.com", regions: ["target"] },
  events: { host: "events.{region}.amazonaws.com", regions: ["target"] },
  firehose: { host: "firehose.{region}.amazonaws.com", regions: ["target"] },
  fms: { host: "fms.{region}.amazonaws.com", regions: ["control-east"] },
  fsx: { host: "fsx.{region}.amazonaws.com", regions: ["target"] },
  glacier: { host: "glacier.{region}.amazonaws.com", regions: ["target"] },
  globalaccelerator: {
    host: "globalaccelerator.{region}.amazonaws.com",
    regions: ["control-west"],
  },
  glue: { host: "glue.{region}.amazonaws.com", regions: ["target"] },
  guardduty: { host: "guardduty.{region}.amazonaws.com", regions: ["target"] },
  iam: { host: "iam.amazonaws.com", regions: ["control-east"] },
  inspector2: { host: "inspector2.{region}.amazonaws.com", regions: ["target"] },
  kafka: { host: "kafka.{region}.amazonaws.com", regions: ["target"] },
  kafkaconnect: { host: "kafkaconnect.{region}.amazonaws.com", regions: ["target"] },
  kinesis: { host: "kinesis.{region}.amazonaws.com", regions: ["target"] },
  kms: { host: "kms.{region}.amazonaws.com", regions: ["target"] },
  lambda: { host: "lambda.{region}.amazonaws.com", regions: ["target"] },
  lightsail: { host: "lightsail.{region}.amazonaws.com", regions: ["target"] },
  logs: { host: "logs.{region}.amazonaws.com", regions: ["control-east", "target"] },
  macie2: { host: "macie2.{region}.amazonaws.com", regions: ["target"] },
  memorydb: { host: "memory-db.{region}.amazonaws.com", regions: ["target"] },
  mq: { host: "mq.{region}.amazonaws.com", regions: ["target"] },
  neptune: { host: "rds.{region}.amazonaws.com", regions: ["target"] },
  "network-firewall": { host: "network-firewall.{region}.amazonaws.com", regions: ["target"] },
  opensearch: { host: "es.{region}.amazonaws.com", regions: ["target"] },
  organizations: { host: "organizations.us-east-1.amazonaws.com", regions: ["control-east"] },
  rds: { host: "rds.{region}.amazonaws.com", regions: ["target"] },
  redshift: { host: "redshift.{region}.amazonaws.com", regions: ["target"] },
  "resource-explorer-2": {
    host: "resource-explorer-2.{region}.amazonaws.com",
    regions: ["target"],
  },
  resourcegroupstaggingapi: { host: "tagging.{region}.amazonaws.com", regions: ["target"] },
  rolesanywhere: { host: "rolesanywhere.{region}.amazonaws.com", regions: ["target"] },
  route53: { host: "route53.amazonaws.com", regions: ["control-east"] },
  route53domains: { host: "route53domains.{region}.amazonaws.com", regions: ["control-east"] },
  s3: { host: "s3.{region}.amazonaws.com", regions: ["enabled", "target"] },
  s3control: {
    host: "{accountId}.s3-control.{region}.amazonaws.com",
    regions: ["enabled", "target"],
  },
  sagemaker: { host: "api.sagemaker.{region}.amazonaws.com", regions: ["target"] },
  schemas: { host: "schemas.{region}.amazonaws.com", regions: ["target"] },
  secretsmanager: { host: "secretsmanager.{region}.amazonaws.com", regions: ["target"] },
  securityhub: { host: "securityhub.{region}.amazonaws.com", regions: ["target"] },
  servicecatalog: { host: "servicecatalog.{region}.amazonaws.com", regions: ["target"] },
  sesv2: { host: "email.{region}.amazonaws.com", regions: ["target"] },
  shield: { host: "shield.us-east-1.amazonaws.com", regions: ["control-east"] },
  sns: { host: "sns.{region}.amazonaws.com", regions: ["target"] },
  sqs: { host: "sqs.{region}.amazonaws.com", regions: ["target"] },
  ssm: { host: "ssm.{region}.amazonaws.com", regions: ["target"] },
  "ssm-incidents": { host: "ssm-incidents.{region}.amazonaws.com", regions: ["target"] },
  stepfunctions: { host: "states.{region}.amazonaws.com", regions: ["target"] },
  storagegateway: { host: "storagegateway.{region}.amazonaws.com", regions: ["target"] },
  sts: { host: "sts.{region}.amazonaws.com", regions: ["control-east", "target"] },
  support: { host: "support.{region}.amazonaws.com", regions: ["control-east"] },
  transfer: { host: "transfer.{region}.amazonaws.com", regions: ["target"] },
  waf: { host: "waf.amazonaws.com", regions: ["control-east"] },
  "waf-regional": { host: "waf-regional.{region}.amazonaws.com", regions: ["target"] },
  wafv2: { host: "wafv2.{region}.amazonaws.com", regions: ["target"] },
  wellarchitected: { host: "wellarchitected.{region}.amazonaws.com", regions: ["target"] },
  workspaces: { host: "workspaces.{region}.amazonaws.com", regions: ["target"] },
} as const satisfies Readonly<
  Record<string, { readonly host: string; readonly regions: readonly RegionClass[] }>
>;

/** The sandbox network policy shape: the hosts it may reach. */
export interface ScanNetwork {
  readonly allow: readonly string[];
}

const HOST = /^[a-z0-9.-]+\.amazonaws\.com$/;

const ACCOUNT = /^\d{12}$/;

function regionsOf(regionClass: RegionClass, regions: readonly string[]) {
  switch (regionClass) {
    case "target":
    case "enabled":
      return regions;
    case "control-east":
      return ["us-east-1"];
    case "control-west":
      return ["us-west-2"];
  }
}

/**
 * The exact hosts of an AWS scan of one account over its regions.
 * @throws Error for an account or region that is not valid.
 */
export function awsScanNetwork(accountId: string, regions: readonly string[]): ScanNetwork {
  if (!ACCOUNT.test(accountId)) throw new Error("invalid AWS account");

  const scanned = [...new Set(regions)];

  if (scanned.length === 0 || !scanned.every(isAwsRegion)) throw new Error("invalid AWS regions");

  const hosts = new Set<string>();

  for (const endpoint of Object.values(ENDPOINTS)) {
    for (const regionClass of endpoint.regions) {
      for (const region of regionsOf(regionClass, scanned)) {
        const host = endpoint.host
          .replaceAll("{region}", region)
          .replaceAll("{accountId}", accountId);

        if (!HOST.test(host)) throw new Error("AWS endpoint manifest mismatch");

        hosts.add(host);
      }
    }
  }

  return { allow: [...hosts].toSorted() };
}
