import type { ScanProvider } from "@comp/integrations";
import { CREDENTIAL_PATH, type ScanTarget, targetArgs } from "./scan-targets.ts";

/**
 * What runs inside a scan sandbox (spec 9.1.5), ported from comp-neo's
 * `packages/security/src/cloud-scan/runner-scripts.ts` and `scan-targets.ts`: the pinned Prowler
 * install in a root-owned venv, a runner that splits the checks into parallel groups and writes
 * a capped, redacted log, and a converter that keeps only the fields of failed findings we store
 * plus the identities of explicit PASS results. Two bases: `python` (Prowler in its venv) and
 * `powershell`, which adds PowerShell and the modules the Azure and Microsoft 365 checks call.
 */

export const PROWLER_VERSION = "5.44.0";

/** Prowler 5.44.0 supports Python 3.10 to 3.13. */
export const SCAN_RUNTIME = "python3.13";

const INSTALL = "/opt/cloud-scan";

const SCAN = "/tmp/scan";

/** Where the base build notes the Python it found. */
export const PYTHON_PATH_FILE = "/tmp/cloud-scan-python";

export const SCAN_PATHS = {
  install: INSTALL,
  prowler: `${INSTALL}/venv/bin/prowler`,
  python: `${INSTALL}/venv/bin/python`,
  scanner: `${INSTALL}/scanner`,
  launcher: `${INSTALL}/launch_scanner.py`,
  runner: `${INSTALL}/scan_runner.py`,
  converter: `${INSTALL}/convert_findings.py`,
  scan: SCAN,
  output: `${SCAN}/out`,
  log: `${SCAN}/log.tsv`,
  checks: `${SCAN}/checks.txt`,
  /** A key file (Google Cloud), mode 600, only while Prowler runs. */
  credential: CREDENTIAL_PATH,
  /** Written only when every planned check reported: the scan's coverage is `full`. */
  coverage: `${SCAN}/coverage-complete`,
  findings: `${SCAN}/findings.ndjson`,
  passes: `${SCAN}/passes.ndjson`,
  summary: `${SCAN}/summary.json`,
  exit: `${SCAN}/exit`,
  done: `${SCAN}/done`,
} as const;

/** Most log lines the runner writes; later lines are read and dropped. */
export const MAX_LOG_LINES = 20_000;

/** Longest log line text, in characters. */
export const MAX_LOG_CHARS = 1000;

/** Most failed findings the converter writes (spec 9.1.5: output stops at 20,000 findings). */
export const MAX_FINDINGS = 20_000;

/** Most PASS identities the converter writes; past it, the scan cannot verify fixes. */
export const MAX_PASSES = 200_000;

/** Longest text of one finding field. */
export const MAX_FINDING_TEXT = 4000;

/** Most references of one finding. */
export const MAX_REFERENCES = 10;

/** The scanner's name for each provider. */
export const SCANNER_PROVIDERS = {
  aws: "aws",
  gcp: "gcp",
  azure: "azure",
  github: "github",
  m365: "m365",
  googleworkspace: "googleworkspace",
} as const satisfies Record<ScanProvider, string>;

/**
 * Checks a scan never runs, by provider. They read customer content (code, files, log events,
 * pod variables), need a permission that reads secrets, or call hosts the sandbox blocks.
 */
export const EXCLUDED_CHECKS = {
  aws: [
    "awslambda_function_no_secrets_in_code",
    "awslambda_layer_no_secrets_in_content",
    "cloudwatch_log_group_no_secrets_in_logs",
    "codecommit_repository_no_secrets",
    "codepipeline_project_repo_private",
    "ecr_repository_image_no_secrets",
  ],
  gcp: [],
  azure: [
    "apim_threat_detection_llm_jacking",
    "app_function_access_keys_configured",
    "app_function_application_insights_enabled",
    "app_function_ftps_deployment_disabled",
    "app_function_latest_runtime_version",
  ],
  github: ["githubactions_workflow_security_scan", "repository_has_codeowners_file"],
  m365: [
    "defenderxdr_critical_asset_management_pending_approvals",
    "defenderxdr_endpoint_privileged_user_exposed_credentials",
  ],
  googleworkspace: [],
} as const satisfies Record<ScanProvider, readonly string[]>;

/** Scanner processes that run at once. Microsoft 365 opens PowerShell sessions, so fewer. */
export const SCAN_GROUPS_BY_PROVIDER = {
  aws: 4,
  gcp: 4,
  azure: 4,
  github: 4,
  m365: 2,
  googleworkspace: 4,
} as const satisfies Record<ScanProvider, number>;

/** The variables whose values the runner removes from every log line. */
export const SECRET_VARIABLES = [
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "AZURE_CLIENT_SECRET",
  "GITHUB_PERSONAL_ACCESS_TOKEN",
] as const;

/** A POSIX shell word for one argument. */
export const shellQuote = (value: string) =>
  /^[A-Za-z0-9_@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", `'"'"'`)}'`;

// The converter needs no credentials; it runs with an empty environment.
const CLEAN_ENV = "env -i PATH=/usr/bin:/bin";

/** A command for the sandbox. */
export interface ScanCommand {
  readonly cmd: "bash";
  readonly args: readonly string[];
}

/**
 * The detached scan command for a target. It always ends by touching the `done` marker; the
 * scanner's exit code is in `exit`. Credentials come only from the command's environment
 * (`scanEnvironment`), never its text, and only the runner and its scanners get them. A key file
 * goes from `COMPAI_CREDENTIAL_FILE` to a file only the sandbox user can read, the variable is
 * removed first, and the file is deleted when Prowler ends.
 * @throws Error when a target value is not valid.
 */
export function scanCommand(target: ScanTarget): ScanCommand {
  const paths = SCAN_PATHS;
  const provider = SCANNER_PROVIDERS[target.provider];
  const flags = targetArgs(target).map(shellQuote).join(" ");
  const excluded = shellQuote([...EXCLUDED_CHECKS[target.provider]].toSorted().join(","));
  const groups = SCAN_GROUPS_BY_PROVIDER[target.provider];

  const script = [
    `rm -rf ${paths.scan} && mkdir -p ${paths.output} && cd ${paths.scan} || exit 1`,
    // PowerShell modules keep their settings in the user's data folders.
    `mkdir -p "$HOME/.config" "$HOME/.local/share" 2> /dev/null || true`,
    `if [ -n "\${COMPAI_CREDENTIAL_FILE:-}" ]; then (umask 077 && printf '%s' "$COMPAI_CREDENTIAL_FILE" > ${paths.credential}) || exit 1; fi`,
    "unset COMPAI_CREDENTIAL_FILE",
    `${paths.python} -I ${paths.runner} ${paths.scanner} ${paths.log} ${paths.output} ${paths.exit} ${provider} ${excluded} ${groups} ${flags} || [ -s ${paths.exit} ] || echo 1 > ${paths.exit}`,
    `rm -f ${paths.credential}`,
    `${CLEAN_ENV} ${paths.python} -I ${paths.converter} ${paths.output} ${paths.findings} ${paths.passes} ${paths.summary}`,
    `touch ${paths.done}`,
  ].join("\n");

  return { cmd: "bash", args: ["-c", script] };
}
