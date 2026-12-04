import { createHash } from "node:crypto";
import type { ScanBase, ScanProvider } from "@comp/integrations";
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

const PYTHON_PATH_FILE = "/tmp/cloud-scan-python";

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

// Shared by both scripts. Strips terminal codes and control characters, redacts
// credential-shaped text and renames the tool.
const SANITIZE_PY = `SECRET_NAMES = ${JSON.stringify(SECRET_VARIABLES)}
${String.raw`import json
import os
import re
import sys
from datetime import datetime, timezone

ANSI = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-_]")
CONTROL = re.compile(r"[\x00-\x08\x0b-\x1f\x7f-\x9f]")
NAME = re.compile(r"prowler", re.IGNORECASE)
KEY_ID = re.compile(r"(?<![A-Z0-9])(?:AKIA|ASIA)[A-Z0-9]{16}(?![A-Z0-9])")
ASSIGNED = re.compile(r"""(?i)((?:aws_secret_access_key|aws_session_token|password|secret|token)\w*["']?)([ \t]*[=:][ \t]*)("[^"\n]*"|'[^'\n]*'|[^\s,;)\]}]*[A-Za-z0-9][^\s,;)\]}]*)""")
BLOB = re.compile(r"(?<![A-Za-z0-9+/])[A-Za-z0-9+/]{40,}={0,2}")
JWT = re.compile(r"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}")
PRIVATE_KEY = re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----.*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)", re.DOTALL)
SECRETS = sorted({value for value in (os.environ.get(name, "") for name in SECRET_NAMES) if len(value) >= 8}, key=len, reverse=True)
REDACTED = "[REDACTED]"
AGENT = "Cloud Security Agent"


def redact(text):
    for secret in SECRETS:
        text = text.replace(secret, REDACTED)
    text = PRIVATE_KEY.sub(REDACTED, text)
    text = JWT.sub(REDACTED, text)
    text = KEY_ID.sub(REDACTED, text)
    text = ASSIGNED.sub(lambda match: match.group(1) + match.group(2) + REDACTED, text)
    return BLOB.sub(REDACTED, text)


def strip_codes(text, keep_newlines):
    text = ANSI.sub("", text).replace("\r\n", "\n").replace("\t", "  ")
    if not keep_newlines:
        text = text.replace("\n", " ")
    return CONTROL.sub("", text)


def cap(text, limit):
    return text if len(text) <= limit else text[: limit - 3] + "..."


def clean(text, limit, keep_newlines=False):
    return cap(NAME.sub(AGENT, redact(strip_codes(text, keep_newlines))), limit)
`}`;

/**
 * Runs the scan: lists the provider's checks, leaves out the excluded ones, splits the rest by
 * service into at most `groups` scanner processes, and writes their output to the log. When
 * every group exited cleanly and every planned check reported a result, it writes the coverage
 * file: only then is the scan `full`. Arguments: the scanner, the log, the output folder, the
 * exit file, the provider, the excluded checks joined by commas, the number of groups, then the
 * provider's flags, such as `-f eu-west-1`.
 */
export const SCAN_RUNNER_SCRIPT = `${SANITIZE_PY}
MAX_LINES = ${MAX_LOG_LINES}
MAX_CHARS = ${MAX_LOG_CHARS}
PROVIDERS = set(${JSON.stringify(Object.values(SCANNER_PROVIDERS))})
${String.raw`import selectors
import subprocess
import time

MAX_READ = 65536
LIST_SECONDS = 600
CHECK_ID = re.compile(r"[a-z0-9][a-z0-9_]{0,127}")
HEADER = "Check ID: "
NO_RESOURCES = "INFO There are no resources"
OBSERVATION = re.compile(r"^\s+(PASS|FAIL|MANUAL|MUTED\s+\((?:PASS|FAIL|MANUAL)\))\s+")
LOG_LEVEL = re.compile(r'^\s*\{"timestamp": "[^"]+", "filename": "[^"]+", "level": "([A-Z]+)"')
PERMISSION_ERROR = re.compile(r"\b(?:Access\s*Denied\w*|Unauthorized\w*|Forbidden|Permission\s*Denied)\b", re.IGNORECASE)
MISSING_BUCKET_ENCRYPTION = "ServerSideEncryptionConfigurationNotFoundError"


def now():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


class Log:
    def __init__(self, path):
        self.handle = open(path, "a", encoding="utf-8")
        self.written = 0

    def write(self, text):
        if self.written >= MAX_LINES:
            return
        self.written += 1
        try:
            self.handle.write("%d\t%s\t%s\n" % (self.written, now(), text))
            self.handle.flush()
        except Exception:
            pass


def list_checks(scanner, provider, excluded):
    try:
        result = subprocess.run(
            [scanner, provider, "--list-checks-json", "-b", "--no-color"],
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=LIST_SECONDS,
        )
        if result.returncode != 0:
            return None
        checks = json.loads(result.stdout.decode("utf-8", "replace")).get(provider)
    except Exception:
        return None
    if not isinstance(checks, list):
        return None
    kept = [check for check in checks if isinstance(check, str) and CHECK_ID.fullmatch(check) and check not in excluded]
    return sorted(set(kept)) or None


def plan(checks, count):
    services = {}
    for check in checks:
        services.setdefault(check.split("_")[0], []).append(check)
    groups = [[] for _ in range(min(count, len(services)))]
    for service in sorted(services.values(), key=lambda checks: (-len(checks), checks[0])):
        min(groups, key=len).extend(service)
    return [group for group in groups if group]


class Group:
    def __init__(self, log, process, checks):
        self.log = log
        self.process = process
        self.expected = set(checks)
        self.reported = set()
        self.empty = set()
        self.check = None
        self.incomplete = False
        self.pending = b""

    def add(self, raw):
        line = strip_codes(raw.decode("utf-8", "replace"), False).rstrip()
        level = LOG_LEVEL.match(line)
        if level and (
            (level[1] in ("WARNING", "ERROR", "CRITICAL") and PERMISSION_ERROR.search(line))
            or (level[1] in ("ERROR", "CRITICAL") and MISSING_BUCKET_ENCRYPTION not in line)
        ):
            self.incomplete = True
        text = clean(line, MAX_CHARS).rstrip()
        if not text.strip():
            return
        if text.startswith(HEADER):
            name = text[len(HEADER):].split(" ", 1)[0]
            self.check = name if CHECK_ID.fullmatch(name) else None
        elif self.check and text.strip() == NO_RESOURCES:
            self.empty.add(self.check)
        elif OBSERVATION.match(text):
            if self.check:
                self.reported.add(self.check)
            else:
                self.incomplete = True
        self.log.write(text)

    def feed(self, data):
        self.pending += data
        while True:
            end = self.pending.find(b"\n")
            if end < 0:
                break
            self.add(self.pending[:end])
            self.pending = self.pending[end + 1 :]
        if len(self.pending) > MAX_READ:
            self.add(self.pending)
            self.pending = b""

    def close(self):
        if self.pending:
            self.add(self.pending)
            self.pending = b""


def run(scanner, log, output, provider, flags, excluded, groups):
    selector = selectors.DefaultSelector()
    running = []
    for index, checks in enumerate(groups, 1):
        command = [scanner, provider, "-M", "json-ocsf", "-o", output, "-F", "scan-%d" % index, *flags]
        command += ["-b", "--no-color", "--verbose", "--only-logs", "-z", "-c", *checks]
        process = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        group = Group(log, process, checks)
        selector.register(process.stdout, selectors.EVENT_READ, group)
        running.append(group)
    while selector.get_map():
        for key, _ in selector.select(timeout=1.0):
            group = key.data
            try:
                data = os.read(key.fd, MAX_READ)
            except OSError:
                group.incomplete = True
                data = b""
            if data:
                group.feed(data)
            else:
                selector.unregister(key.fileobj)
                group.close()
    codes = [group.process.wait() for group in running]
    complete = all(
        not group.incomplete and (group.reported | group.empty) == group.expected for group in running
    )
    return next((code for code in codes if code != 0), 0), complete


def main():
    scanner, log_path, output, exit_path, provider, skipped, count = sys.argv[1:8]
    excluded = {check for check in skipped.split(",") if CHECK_ID.fullmatch(check)}
    groups = max(1, min(8, int(count))) if count.isdigit() else 1
    flags = sys.argv[8:]
    log = Log(log_path)
    code = 1
    if provider not in PROVIDERS:
        with open(exit_path, "w", encoding="utf-8") as handle:
            handle.write("1\n")
        return
    try:
        checks = list_checks(scanner, provider, excluded)
        if checks:
            log.write("Executing %d checks, please wait..." % len(checks))
            with open(os.path.join(os.path.dirname(log_path), "checks.txt"), "w", encoding="utf-8") as handle:
                handle.write("\n".join(checks) + "\n")
            code, complete = run(scanner, log, output, provider, flags, excluded, plan(checks, groups))
            if code == 0 and complete:
                with open(os.path.join(os.path.dirname(log_path), "coverage-complete"), "w", encoding="utf-8") as handle:
                    handle.write("%d\n" % len(checks))
    finally:
        with open(exit_path, "w", encoding="utf-8") as handle:
            handle.write("%d\n" % code)


main()
`}`;

/** Starts the pinned scanner from its venv. */
export const SCANNER_LAUNCHER_SCRIPT = String.raw`import sys


def main():
    from prowler.__main__ import prowler

    sys.argv[0] = "prowler"
    return prowler()


sys.exit(main())
`;

/**
 * Converts the OCSF findings files of every group into NDJSON of failed, unmuted findings with
 * only the fields we store, the identities of explicit PASS results (one JSON array per line:
 * check, account, region, resource), and a summary. Raw resource data and tags are never read.
 */
export const FINDINGS_CONVERTER_SCRIPT = `${SANITIZE_PY}
MAX_FINDINGS = ${MAX_FINDINGS}
MAX_PASSES = ${MAX_PASSES}
MAX_TEXT = ${MAX_FINDING_TEXT}
MAX_REFERENCES = ${MAX_REFERENCES}
MAX_INPUT = 1 << 30
${String.raw`CHECK_ID = re.compile(r"[a-z0-9][a-z0-9_]{0,127}")
SEVERITY_IDS = {1: "informational", 2: "low", 3: "medium", 4: "high", 5: "critical", 6: "critical"}


def obj(value):
    return value if isinstance(value, dict) else {}


def text(value):
    return clean(value, MAX_TEXT, keep_newlines=True).strip() if isinstance(value, str) else ""


def ident(value, limit=MAX_TEXT):
    if not isinstance(value, str):
        return ""
    return KEY_ID.sub(REDACTED, strip_codes(value, False)).strip()[:limit]


def reference(value):
    if not isinstance(value, str):
        return None
    value = value.strip()
    if not value.startswith("https://") or len(value) > MAX_TEXT or NAME.search(value):
        return None
    if any(character.isspace() or ord(character) < 32 for character in value):
        return None
    return value


def severity(item):
    value = item.get("severity")
    if isinstance(value, str) and value.strip():
        return ident(value, 32).lower()
    return SEVERITY_IDS.get(item.get("severity_id"), "informational")


def convert(item):
    info = obj(item.get("finding_info"))
    metadata = obj(item.get("metadata"))
    remediation = obj(item.get("remediation"))
    cloud = obj(item.get("cloud"))
    resources = item.get("resources")
    resource = obj(resources[0]) if isinstance(resources, list) and resources else {}
    check_id = ident(metadata.get("event_code"), 128)
    if not CHECK_ID.fullmatch(check_id):
        return None
    references = remediation.get("references")
    references = references[:50] if isinstance(references, list) else []
    return {
        "check_id": check_id,
        "service": ident(obj(resource.get("group")).get("name"), 64) or check_id.split("_")[0],
        "severity": severity(item),
        "title": text(info.get("title")),
        "status_detail": text(item.get("status_detail")),
        "description": text(info.get("desc")),
        "risk": text(item.get("risk_details")),
        "remediation": text(remediation.get("desc")),
        "references": [kept for kept in map(reference, references) if kept][:MAX_REFERENCES],
        "account_id": ident(obj(cloud.get("account")).get("uid"), 64),
        "region": ident(resource.get("region") or cloud.get("region"), 64),
        "resource_uid": ident(resource.get("uid")),
        "resource_name": ident(resource.get("name")),
        "resource_type": ident(resource.get("type"), 256),
    }


def pass_identity(item):
    cloud = obj(item.get("cloud"))
    resources = item.get("resources")
    if not isinstance(resources, list) or len(resources) != 1 or not isinstance(resources[0], dict):
        return None
    resource = resources[0]
    check = obj(item.get("metadata")).get("event_code")
    account = obj(cloud.get("account")).get("uid")
    region = resource.get("region") or cloud.get("region") or "global"
    uid = resource.get("uid") or resource.get("name")
    if not all(isinstance(value, str) and value and value == ident(value, limit)
               for value, limit in ((check, 128), (account, 64), (region, 64), (uid, MAX_TEXT))):
        return None
    if not CHECK_ID.fullmatch(check):
        return None
    return json.dumps([check, account, region, uid], ensure_ascii=True, separators=(",", ":"))


def load(path, summary):
    try:
        if os.path.getsize(path) > MAX_INPUT:
            raise ValueError("findings file too large")
        with open(path, encoding="utf-8") as handle:
            items = json.load(handle)
        if not isinstance(items, list):
            raise ValueError("findings file is not a list")
        return items
    except Exception:
        summary["readable"] = False
        return []


def sources(folder):
    try:
        names = sorted(name for name in os.listdir(folder) if name.endswith(".ocsf.json"))
    except Exception:
        return []
    return [os.path.join(folder, name) for name in names]


def main():
    folder, findings_path, passes_path, summary_path = sys.argv[1:5]
    summary = {"failed": 0, "passed": 0, "truncated": False, "passesTruncated": False, "readable": True}
    written = 0
    passes = 0
    with open(findings_path, "w", encoding="utf-8") as out, open(passes_path, "w", encoding="ascii") as pass_out:
        for item in (item for source in sources(folder) for item in load(source, summary)):
            if not isinstance(item, dict) or item.get("status") == "Suppressed":
                continue
            status = item.get("status_code")
            if status == "PASS":
                summary["passed"] += 1
                identity = pass_identity(item)
                if identity is None:
                    continue
                if passes >= MAX_PASSES:
                    summary["passesTruncated"] = True
                    continue
                pass_out.write(identity + "\n")
                passes += 1
                continue
            if status != "FAIL":
                continue
            summary["failed"] += 1
            if written >= MAX_FINDINGS:
                summary["truncated"] = True
                continue
            row = convert(item)
            if row is None:
                continue
            out.write(json.dumps(row, ensure_ascii=True, separators=(",", ":")) + "\n")
            written += 1
    with open(summary_path, "w", encoding="utf-8") as handle:
        json.dump(summary, handle)


main()
`}`;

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

/** One setup step of a base snapshot. */
export interface SetupStep {
  readonly name: string;
  readonly script: string;
  readonly sudo: boolean;
}

const writeScript = (path: string, content: string, mode = "0644") =>
  `printf '%s' '${Buffer.from(content).toString("base64")}' | base64 -d > ${path} && chmod ${mode} ${path}`;

/** Runs the launcher in isolated, unbuffered Python, so each line reaches the runner at once. */
const SCANNER_SCRIPT = `#!/bin/bash
exec ${SCAN_PATHS.python} -I -u ${SCAN_PATHS.launcher} "$@"
`;

/** PowerShell for the Azure and Microsoft 365 scans. Each download is checked against its SHA-256. */
export const POWERSHELL_VERSION = "7.5.11";

const POWERSHELL_SHA256 = "82a8b13d92b0f3ae48e56cf2f3f7961679371736ca90145ca71617c2913ba9d8";

export const POWERSHELL_HOME = "/opt/microsoft/powershell/7";

/** The modules the Exchange Online and Teams checks call, pinned with their SHA-256. */
export const POWERSHELL_MODULES = [
  {
    name: "ExchangeOnlineManagement",
    version: "3.9.2",
    sha256: "3c9d862971e7e620fb3b3b76dcc5bf8949e8e40cf860fa1c3099fbc78669ef93",
  },
  {
    name: "MicrosoftTeams",
    version: "7.9.0",
    sha256: "731b487777b2a2ba7fb3cfb4112799d3408dc695e8814921251cd3572e948a3e",
  },
  {
    name: "MSAL.PS",
    version: "4.37.0.0",
    sha256: "3bce5245a6ca83be3a01696c6781d254bc217b6514ef6ddb7f309b08fa2fb2db",
  },
] as const;

const PYTHON_STEPS: readonly SetupStep[] = [
  {
    name: "locate python",
    script: `py=$(command -v python3.13 || command -v python3) && "$py" -c 'import sys; sys.exit(0 if (3, 10) <= sys.version_info[:2] <= (3, 13) else 1)' && printf '%s' "$py" > ${PYTHON_PATH_FILE}`,
    sudo: false,
  },
  {
    name: "install",
    script: `py=$(cat ${PYTHON_PATH_FILE}) && install -d -m 0755 -o root -g root ${INSTALL} && "$py" -m venv --without-pip ${INSTALL}/venv && "$py" -m pip --python ${INSTALL}/venv/bin/python install --no-cache-dir --disable-pip-version-check --root-user-action=ignore --quiet prowler==${PROWLER_VERSION}`,
    sudo: true,
  },
  {
    name: "scripts",
    script: [
      writeScript(SCAN_PATHS.runner, SCAN_RUNNER_SCRIPT),
      writeScript(SCAN_PATHS.launcher, SCANNER_LAUNCHER_SCRIPT),
      writeScript(SCAN_PATHS.converter, FINDINGS_CONVERTER_SCRIPT),
      writeScript(SCAN_PATHS.scanner, SCANNER_SCRIPT, "0755"),
    ].join(" && "),
    sudo: true,
  },
  {
    name: "verify",
    script: `${SCAN_PATHS.prowler} --version | grep -qF 'Prowler ${PROWLER_VERSION}'`,
    sudo: false,
  },
];

const POWERSHELL_STEPS: readonly SetupStep[] = [
  {
    // The tarball runs on x86_64 only, like the sandbox.
    name: "install powershell",
    script: [
      `[ "$(uname -m)" = x86_64 ]`,
      `tmp=$(mktemp -d)`,
      `curl -fsSL --retry 3 -o "$tmp/pwsh.tar.gz" https://github.com/PowerShell/PowerShell/releases/download/v${POWERSHELL_VERSION}/powershell-${POWERSHELL_VERSION}-linux-x64.tar.gz`,
      `echo "${POWERSHELL_SHA256}  $tmp/pwsh.tar.gz" | sha256sum -c --quiet -`,
      `install -d -m 0755 ${POWERSHELL_HOME}`,
      `tar -xzf "$tmp/pwsh.tar.gz" -C ${POWERSHELL_HOME}`,
      `chmod 0755 ${POWERSHELL_HOME}/pwsh`,
      `ln -sf ${POWERSHELL_HOME}/pwsh /usr/bin/pwsh`,
      `rm -rf "$tmp"`,
    ].join(" && "),
    sudo: true,
  },
  {
    // Each module is unpacked where every user's PowerShell finds it.
    name: "install powershell modules",
    script: [
      `py=$(cat ${PYTHON_PATH_FILE})`,
      `tmp=$(mktemp -d)`,
      ...POWERSHELL_MODULES.map((module) => {
        const folder = `${POWERSHELL_HOME}/Modules/${module.name}/${module.version}`;

        return [
          `curl -fsSL --retry 3 -o "$tmp/${module.name}.nupkg" https://www.powershellgallery.com/api/v2/package/${module.name}/${module.version}`,
          `echo "${module.sha256}  $tmp/${module.name}.nupkg" | sha256sum -c --quiet -`,
          `install -d -m 0755 ${folder}`,
          `"$py" -m zipfile -e "$tmp/${module.name}.nupkg" ${folder}`,
          `rm -rf ${folder}/_rels ${folder}/package '${folder}/[Content_Types].xml' ${folder}/*.nuspec`,
        ].join(" && ");
      }),
      `chmod -R a+rX ${POWERSHELL_HOME}/Modules`,
      `rm -rf "$tmp"`,
    ].join(" && "),
    sudo: true,
  },
  {
    name: "verify powershell",
    script: `POWERSHELL_TELEMETRY_OPTOUT=1 pwsh -NoLogo -NoProfile -NonInteractive -Command 'if ((Get-Module -ListAvailable ${POWERSHELL_MODULES.map((module) => module.name).join(",")} | Select-Object -ExpandProperty Name -Unique).Count -ne ${POWERSHELL_MODULES.length}) { exit 1 }'`,
    sudo: false,
  },
];

/**
 * Builds each base: finds a supported Python, installs the pinned Prowler into a root-owned venv,
 * writes the scripts, and checks the installed version. The `powershell` base also installs the
 * pinned PowerShell and its modules. Only this build reaches the package hosts, and it has no
 * credential.
 */
export const SCAN_SETUP = {
  python: PYTHON_STEPS,
  powershell: [...PYTHON_STEPS, ...POWERSHELL_STEPS],
} as const satisfies Record<ScanBase, readonly SetupStep[]>;

/** Package hosts only: each base is built before any credential exists. */
export const SETUP_HOSTS = {
  python: ["pypi.org", "files.pythonhosted.org"],
  powershell: [
    "pypi.org",
    "files.pythonhosted.org",
    "github.com",
    "release-assets.githubusercontent.com",
    "objects.githubusercontent.com",
    "www.powershellgallery.com",
    "cdn.powershellgallery.com",
  ],
} as const satisfies Record<ScanBase, readonly string[]>;

const REBUILD_LABEL = /^[a-z0-9][a-z0-9.-]{0,31}$/;

/**
 * A base snapshot's name: a hash of the base, the Prowler version, the runtime, the sandbox region
 * and the setup steps (which hold every script), so any change builds a new base. A rebuild label
 * forces a new base without a code change.
 */
export function scanBaseName(options: {
  readonly sandboxRegion: string;
  readonly base?: ScanBase | undefined;
  readonly rebuild?: string | undefined;
}): string {
  if (options.rebuild !== undefined && !REBUILD_LABEL.test(options.rebuild))
    throw new Error("invalid scan base rebuild label");

  const base = options.base ?? "python";

  const hash = createHash("sha256")
    .update(
      JSON.stringify({
        base,
        version: PROWLER_VERSION,
        runtime: SCAN_RUNTIME,
        region: options.sandboxRegion,
        steps: SCAN_SETUP[base],
        rebuild: options.rebuild,
      }),
    )
    .digest("hex");

  return `comp-scan-${hash.slice(0, 20)}`;
}
