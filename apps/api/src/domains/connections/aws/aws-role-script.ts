import {
  ROLE_MAX_SESSION_SECONDS,
  VENDOR_AWS_MANAGED_POLICIES,
  vendorAwsAdditionsPolicy,
  vendorAwsRoleName,
} from "./aws-template.ts";

const PRINCIPAL_ARN = /^arn:aws:iam::\d{12}:(?:role|user)\/[A-Za-z0-9_+=,.@/-]+$/;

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
