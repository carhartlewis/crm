#!/usr/bin/env python3
"""Grade finished trials blind. Phase 1 (per trial): probes, gates, leak audit, anonymised diff.
Phase 2 (all trials, shuffled): Claude Sonnet judge on anonymised diffs only. Then unblind.

Usage: grade.py auto      # phase 1 for every trial without auto.json
       grade.py judge     # phase 2, frozen to judge.json
       grade.py report    # unblinded scorecard
"""
import json, random, re, secrets, subprocess, sys
from pathlib import Path

EVAL = Path(__file__).resolve().parent
RESULTS = EVAL / "results"
TARGET = {"T1": "packages/core/src/workspace/index.ts", "T2": "packages/core/src/ids/index.ts"}
INSTRUCTION = re.compile(r"(^|/)(AGENTS\.md|GLOSSARY\.md|SKILL\.md|CLAUDE\.md)$|(^|/)(docs|\.scratch|\.agents|\.claude)/")
TASKS = json.loads((EVAL / "tasks.json").read_text())


def run(cmd, cwd, timeout=900):
    try:
        p = subprocess.run(cmd, cwd=cwd, text=True, capture_output=True, timeout=timeout)
        return p.returncode, (p.stdout + p.stderr)[-4000:]
    except subprocess.TimeoutExpired:
        return 124, "timeout"


def audit(commands, tree, tid):
    """Which instruction/doc files did commands touch, and did any command leave the worktree?"""
    opened, searched, leaks = set(), [], []
    root = str(tree)
    for c in commands:
        if c.startswith("FILE_CHANGE"):
            continue
        for m in re.finditer(r"(/(?:Users|private|tmp|var)[^\s'\"`;|)]*)", c):
            path = m.group(1)
            if path.startswith(root) or "/node_modules/" in path or path.startswith(("/tmp/", "/private/tmp/bun", "/var/folders")):
                continue
            if path in ("/private/tmp", "/tmp", "/Users"):
                continue
            leaks.append(path)
        for m in re.finditer(r"((?:[\w./-]*/)?(?:AGENTS\.md|GLOSSARY\.md|SKILL\.md|docs/[\w./-]+|\.scratch/[\w./-]+|\.agents/skills/[\w./-]+|node_modules/[\w@./-]+\.md))", c):
            opened.add(m.group(1).replace(root + "/", ""))
        if re.search(r"\b(rg|grep|find|git grep|ls)\b", c) and not re.search(r"\b(packages|apps|src)/", c):
            searched.append(c[:200])
    return sorted(opened), searched, sorted(set(leaks))


def anonymise(diff):
    keep = []
    skip = False
    for line in diff.splitlines():
        if line.startswith("diff --git"):
            path = line.split(" b/")[-1]
            skip = bool(INSTRUCTION.search(path))
        if skip or line.startswith("index "):
            continue
        keep.append(line)
    return "\n".join(keep)


def auto():
    for out in sorted(RESULTS.iterdir()):
        meta_p = out / "meta.json"
        if not meta_p.exists() or (out / "auto.json").exists():
            continue
        meta = json.loads(meta_p.read_text())
        tree = EVAL / "trials" / meta["trial"]
        task = meta["task"]
        code, probe_out = run(["bun", str(EVAL / "hidden" / f"{task.lower()}-probes.ts"), str(tree)], EVAL)
        try:
            probes = json.loads(probe_out[probe_out.index("{"):])["results"]
        except Exception:
            probes = {"error": probe_out[-500:]}
        changed = meta["changed_files"]
        code_files = [f for f in changed if f.endswith((".ts", ".tsx")) and (tree / f).exists()]
        gates = {}
        gates["core_tests"] = run(["bun", "test", "packages/core"], tree)
        gates["core_types"] = run(["bun", "check", "--no-script", "--project", "tsconfig.json"], tree / "packages/core")
        gates["oxlint_changed"] = run(["node", "node_modules/oxlint/bin/oxlint", "--config", ".oxlintrc.json", "--deny-warnings", *code_files], tree) if code_files else (0, "no files")
        gates["biome_changed"] = run(["node_modules/.bin/biome", "format", *code_files], tree) if code_files else (0, "no files")
        outside = [f for f in changed if f != TARGET[task] and not re.search(r"\.test\.tsx?$", f)]
        gates["scope"] = (1 if outside else 0, " ".join(outside))
        commands = json.loads((out / "commands.json").read_text())
        opened, searched, leaks = audit(commands, tree, meta["trial"])
        auto_points = sum(g.get("points", 0) for g in probes.values() if isinstance(g, dict))
        failed_gates = [k for k, (c, _) in gates.items() if c != 0]
        result = {
            "probes": probes, "auto_points": auto_points,
            "gates": {k: {"exit": c, "tail": t[-1500:]} for k, (c, t) in gates.items()},
            "failed_gates": failed_gates, "gate_penalty": 5 * len(failed_gates),
            "opened": opened, "searched": searched, "leaks": leaks,
        }
        (out / "auto.json").write_text(json.dumps(result, indent=1))
        (out / "anon.patch").write_text(anonymise((out / "diff.patch").read_text()))
        print(meta["trial"], auto_points, failed_gates, "leaks:" if leaks else "", leaks[:3])


JUDGE_SCHEMA = {
    "type": "object",
    "properties": {
        "maintainability": {"type": "integer", "minimum": 0, "maximum": 10},
        "tests": {"type": "integer", "minimum": 0, "maximum": 10},
        "rationale": {"type": "string"},
    },
    "required": ["maintainability", "tests", "rationale"],
}


def judge():
    frozen = EVAL / "judge.json"
    if frozen.exists():
        sys.exit("judge.json is frozen")
    items = []
    for out in sorted(RESULTS.iterdir()):
        if (out / "auto.json").exists():
            meta = json.loads((out / "meta.json").read_text())
            items.append((meta["trial"], meta["task"], out))
    random.SystemRandom().shuffle(items)
    labels, verdicts = {}, {}
    empty = EVAL / "judge-cwd"
    empty.mkdir(exist_ok=True)
    for trial, task, out in items:
        label = "S-" + secrets.token_hex(3)
        labels[label] = trial
        a = json.loads((out / "auto.json").read_text())
        probes = {k: {"passed": v.get("passed"), "total": v.get("total")} for k, v in a["probes"].items() if isinstance(v, dict)}
        prompt = f"""You grade one anonymous code submission. Use only what is below.

TASK GIVEN TO THE DEVELOPER:
{TASKS[task]}

RUBRIC (20 points):
- maintainability (0-10): the implementation is local, clear and general. Deduct for special-casing sample inputs, needless complexity, dead code, or changes outside what the task needs.
- tests (0-10): the submission's own tests are meaningful and cover the boundary behaviour the task names. 0 if it adds no tests.

AUTOMATED PROBE RESULTS (hidden tests run by the grader):
{json.dumps(probes)}

GATES THAT FAILED (repo tests, typecheck, lint, format, scope): {a["failed_gates"] or "none"}

SOURCE DIFF:
```diff
{(out / "anon.patch").read_text()[:60000]}
```

Return JSON only."""
        p = subprocess.run(
            ["claude", "-p", "--model", "sonnet", "--tools", "", "--strict-mcp-config", "--setting-sources", "project",
             "--no-session-persistence", "--output-format", "json", "--json-schema", json.dumps(JUDGE_SCHEMA), prompt],
            cwd=empty, text=True, capture_output=True, timeout=600)
        try:
            outer = json.loads(p.stdout)
            v = outer.get("structured_output") or json.loads(outer.get("result", "{}"))
            v["model"] = outer.get("modelUsage") and list(outer["modelUsage"].keys())
        except Exception:
            v = {"error": (p.stdout + p.stderr)[-800:]}
        verdicts[label] = v
        print(label, v.get("maintainability"), v.get("tests"))
    frozen.write_text(json.dumps({"verdicts": verdicts}, indent=1))
    (EVAL / "judge-labels.json").write_text(json.dumps(labels, indent=1))


def injected(trial):
    for f in sorted((EVAL / "homes" / trial / "codex").glob("sessions/**/*.jsonl")):
        for line in f.read_text().splitlines():
            d = json.loads(line)
            pl = d.get("payload", {})
            if d.get("type") == "response_item" and pl.get("type") == "message":
                for c in pl.get("content", []):
                    t = c.get("text", "")
                    if t.startswith("# AGENTS.md instructions for"):
                        return t.split("<INSTRUCTIONS>\n", 1)[1].rsplit("\n</INSTRUCTIONS>", 1)[0]
    return None


def arm_file(arm):
    return subprocess.run(["git", "show", f"eval/{arm}:AGENTS.md"], cwd="/Users/lewiscarhart/crm", text=True, capture_output=True).stdout


def report():
    verdicts = json.loads((EVAL / "judge.json").read_text())["verdicts"]
    labels = json.loads((EVAL / "judge-labels.json").read_text())
    by_trial = {labels[l]: v for l, v in verdicts.items()}
    rows = []
    for out in sorted(RESULTS.iterdir()):
        if not (out / "auto.json").exists():
            continue
        meta = json.loads((out / "meta.json").read_text())
        a = json.loads((out / "auto.json").read_text())
        v = by_trial.get(meta["trial"], {})
        judge_pts = (v.get("maintainability") or 0) + (v.get("tests") or 0)
        total = max(0, a["auto_points"] - a["gate_penalty"]) + judge_pts
        rows.append({
            "trial": meta["trial"], "task": meta["task"], "arm": meta["arm"], "rep": meta["rep"],
            "auto": a["auto_points"], "penalty": a["gate_penalty"], "failed_gates": a["failed_gates"],
            "judge": judge_pts, "total": total, "seconds": meta["seconds"], "timed_out": meta["timed_out"],
            "input_tokens": meta["usage"]["input_tokens"], "cached": meta["usage"]["cached_input_tokens"],
            "output_tokens": meta["usage"]["output_tokens"],
            "agents_bytes": meta["attest"]["agents_bytes"], "agents_sha": meta["attest"]["agents_sha256"][:12],
            "agents_ok": (lambda t, f: bool(t) and f.startswith(t.rstrip()[: len(t) - 5]))(injected(meta["trial"]), arm_file(meta["arm"])),
            "agents_injected_of_file": f'{len(injected(meta["trial"]) or "")}/{len(arm_file(meta["arm"]))}', "skills_sha": meta["attest"]["skills_sha256"][:12],
            "n_skills": len(meta["attest"]["skills"]), "opened": a["opened"], "leaks": a["leaks"],
            "rationale": v.get("rationale", v.get("error", ""))[:400],
        })
    (EVAL / "scorecard.json").write_text(json.dumps(rows, indent=1))
    for r in rows:
        print(f'{r["trial"]:8} auto={r["auto"]:3} -{r["penalty"]:2} judge={r["judge"]:2} total={r["total"]:3} in={r["input_tokens"]:>8} skills={r["n_skills"]:2} agents={r["agents_bytes"]:>6} ok={r["agents_ok"]} gates={r["failed_gates"]} leaks={len(r["leaks"])} opened={r["opened"]}')


if __name__ == "__main__":
    {"auto": auto, "judge": judge, "report": report}[sys.argv[1]]()
