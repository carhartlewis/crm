import { MAX_FINDING_TEXT, MAX_FINDINGS, MAX_PASSES, MAX_REFERENCES } from "./prowler.ts";
import { SANITIZE_PY } from "./prowler-scripts.ts";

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
