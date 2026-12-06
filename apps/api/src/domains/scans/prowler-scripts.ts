import { MAX_LOG_CHARS, MAX_LOG_LINES, SCANNER_PROVIDERS, SECRET_VARIABLES } from "./prowler.ts";

/**
 * The Python scripts a scan base holds (spec 9.1.5): the runner that splits the checks into
 * groups and writes a capped, redacted log, and the launcher. The converter is in
 * `prowler-converter.ts`; both share `SANITIZE_PY`.
 */

// Shared by both scripts. Strips terminal codes and control characters, redacts
// credential-shaped text and renames the tool.
export const SANITIZE_PY = `SECRET_NAMES = ${JSON.stringify(SECRET_VARIABLES)}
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
