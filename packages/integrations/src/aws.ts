/**
 * The shape of an IAM role ARN that an AWS vendor connection takes (spec 9.1.3), shared by the
 * connect form and the API, which also assumes the role before it saves it.
 */

/** A role in the commercial partition, with an optional path. */
export const AWS_ROLE_ARN =
  /^arn:aws:iam::\d{12}:role\/(?:[A-Za-z0-9+=,.@_-]+\/)*[A-Za-z0-9+=,.@_-]+$/;

/** The longest role ARN AWS allows. */
export const AWS_ROLE_ARN_MAX = 2048;

/** Whether text, trimmed, is a role ARN the API takes. */
export function isAwsRoleArn(value: string) {
  const arn = value.trim();

  return arn.length <= AWS_ROLE_ARN_MAX && AWS_ROLE_ARN.test(arn);
}
