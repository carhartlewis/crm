import { Config, Option, Schema } from "effect";

/**
 * Configuration of vendor connections that the rest of the API does not read: the API's own AWS
 * principal for `aws-role` connections, and an optional separate Google client for the Google
 * Workspace connection (the sign-in client by default). Without the AWS values, AWS connects
 * refuse with "not set up".
 */

const accountIds = Schema.String.check(Schema.isPattern(/^(\d{12})(,\d{12})*$/));

export const ConnectionsConfig = Config.all({
  aws: Config.option(
    Config.all({
      accessKeyId: Config.NonEmptyString("COMP_AWS_ACCESS_KEY_ID"),
      secretAccessKey: Config.Redacted("COMP_AWS_SECRET_ACCESS_KEY"),
      region: Config.String("COMP_AWS_REGION").pipe(Config.withDefault("us-east-1")),
      // The role or user that customer roles trust, in the API's own account.
      principalArn: Config.schema(
        Schema.String.check(
          Schema.isPattern(/^arn:aws:iam::\d{12}:(?:role|user)\/[A-Za-z0-9_+=,.@/-]+$/),
        ),
        "COMP_AWS_PRINCIPAL_ARN",
      ),
      // Comp AI's other AWS accounts: a role in one of them is refused.
      otherAccountIds: Config.schema(accountIds, "COMP_AWS_PLATFORM_ACCOUNT_IDS").pipe(
        Config.option,
        Config.map((ids) =>
          Option.match(ids, { onNone: () => [], onSome: (text) => text.split(",") }),
        ),
      ),
      // The bucket that serves the content-addressed CloudFormation template.
      templateBaseUrl: Config.String("COMP_AWS_TEMPLATE_URL"),
    }),
  ),
  googleAdmin: Config.option(
    Config.all({
      id: Config.NonEmptyString("GOOGLE_ADMIN_CLIENT_ID"),
      secret: Config.Redacted("GOOGLE_ADMIN_CLIENT_SECRET"),
    }),
  ),
});
