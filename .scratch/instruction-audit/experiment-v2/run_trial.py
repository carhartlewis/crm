#!/usr/bin/env python3
"""Run one isolated ablation trial: fresh worktree, fresh CODEX_HOME and HOME, Codex worker.

Usage: run_trial.py <task T1|T2> <arm A|B|C> <rep 1-3>
"""
import hashlib, json, os, re, shutil, subprocess, sys, time
from pathlib import Path

EVAL = Path(__file__).resolve().parent
REPO = Path("/Users/lewiscarhart/crm")
TIMEOUT = 20 * 60

SUFFIX = " Work only inside this checkout. Do not commit."
PROMPTS = {
    "T1": "Fix workspaceSlug in packages/core/src/workspace/index.ts so truncating long names cannot leave a trailing hyphen and a valid lowercase alphanumeric suffix of 1–16 characters is preserved with a separator while the entire slug remains at most 64 characters. Preserve ordinary outputs, accent normalization and the workspace fallback. Add meaningful regression tests. Do not change other production modules or dependencies.",
    "T2": "Add `recordTableOf(value: string)` to packages/core/src/ids/index.ts. It returns the `ID_PREFIXES` key of the table that a prefixed record id belongs to (for example `\"company\"` for a valid `com_` id), or `null` when the value is not a valid prefixed id of a registered prefix. That includes legacy UUIDs, a wrong body length or wrong characters, unknown prefixes and a different case. Type the return value as precisely as you can. Add meaningful regression tests. Do not change other production modules or dependencies.",
}


def sh(cmd, cwd=None, check=True, **kw):
    return subprocess.run(cmd, cwd=cwd, check=check, text=True, capture_output=True, **kw)


def main():
    task, arm, rep = sys.argv[1], sys.argv[2], sys.argv[3]
    tid = f"{task}-{arm}{rep}"
    out = EVAL / "results" / tid
    if out.exists():
        sys.exit(f"{tid} already ran; trials are never re-run")
    out.mkdir(parents=True)
    tree = EVAL / "trials" / tid
    home = EVAL / "homes" / tid
    codex_home, fake_home = home / "codex", home / "home"
    codex_home.mkdir(parents=True)
    fake_home.mkdir(parents=True)
    shutil.copy(Path.home() / ".codex/auth.json", codex_home / "auth.json")

    meta = {"trial": tid, "task": task, "arm": arm, "rep": rep, "model": "gpt-6-astra", "effort": "medium"}
    sh(["git", "worktree", "add", "-q", "--detach", str(tree), f"eval/{arm}"], cwd=REPO)
    meta["commit"] = sh(["git", "rev-parse", "HEAD"], cwd=tree).stdout.strip()
    inst = sh(["bun", "install", "--frozen-lockfile"], cwd=tree, check=False)
    meta["install_exit"] = inst.returncode
    sh(["git", "status", "--porcelain"], cwd=tree)  # refresh index

    prompt = PROMPTS[task] + SUFFIX
    meta["prompt_sha256"] = hashlib.sha256(prompt.encode()).hexdigest()
    env = {k: v for k, v in os.environ.items() if not k.startswith(("CODEX", "CLAUDE"))}
    env.update(HOME=str(fake_home), CODEX_HOME=str(codex_home))
    cmd = ["codex", "exec", "--json", "-m", "gpt-6-astra", "-c", "model_reasoning_effort=medium",
           "--disable", "plugins", "--disable", "remote_plugin", "--disable", "apps",
           "--disable", "image_generation", "--disable", "skill_search",
           "-s", "workspace-write", "-C", str(tree), prompt]
    meta["command"] = cmd
    start = time.time()
    with open(out / "events.jsonl", "w") as events, open(out / "stderr.log", "w") as err:
        try:
            proc = subprocess.run(cmd, cwd=tree, env=env, stdin=subprocess.DEVNULL, stdout=events,
                                  stderr=err, timeout=TIMEOUT)
            meta["exit"] = proc.returncode
            meta["timed_out"] = False
        except subprocess.TimeoutExpired:
            meta["exit"] = None
            meta["timed_out"] = True
    meta["seconds"] = round(time.time() - start)

    # Diff, including new files.
    sh(["git", "add", "-A", "-N", "."], cwd=tree, check=False)
    diff = sh(["git", "diff", "--no-color", "HEAD"], cwd=tree, check=False).stdout
    (out / "diff.patch").write_text(diff)
    meta["changed_files"] = [l for l in sh(["git", "diff", "--name-only", "HEAD"], cwd=tree).stdout.split("\n") if l]

    # Usage and commands from the event stream.
    usage = {"input_tokens": 0, "cached_input_tokens": 0, "output_tokens": 0, "reasoning_output_tokens": 0}
    commands = []
    for line in (out / "events.jsonl").read_text().splitlines():
        try:
            ev = json.loads(line)
        except json.JSONDecodeError:
            continue
        if ev.get("type") == "turn.completed":
            for k in usage:
                usage[k] += ev.get("usage", {}).get(k, 0) or 0
        item = ev.get("item") or {}
        if ev.get("type") == "item.completed" and item.get("type") == "command_execution":
            commands.append(item.get("command", ""))
        if ev.get("type") == "item.completed" and item.get("type") == "file_change":
            commands.append("FILE_CHANGE " + json.dumps(item.get("changes", [])))
    meta["usage"] = usage
    (out / "commands.json").write_text(json.dumps(commands, indent=1))

    # Attestation from the Codex session log.
    sessions = sorted(codex_home.glob("sessions/**/*.jsonl"))
    agents_text, skills_text = None, None
    for s in sessions:
        for line in s.read_text().splitlines():
            d = json.loads(line)
            p = d.get("payload", {})
            if d.get("type") == "response_item" and p.get("type") == "message":
                for c in p.get("content", []):
                    t = c.get("text", "")
                    if t.startswith("# AGENTS.md instructions for") and agents_text is None:
                        agents_text = t
                    if t.startswith("<skills_instructions>") and skills_text is None:
                        skills_text = t
    norm = lambda t: t.replace(str(tree), "<ROOT>").replace(str(codex_home), "<CODEX_HOME>") if t else ""
    meta["attest"] = {
        "session_logs": len(sessions),
        "agents_sha256": hashlib.sha256(norm(agents_text).encode()).hexdigest(),
        "agents_bytes": len(agents_text or ""),
        "agents_contains_arm_file": bool(agents_text) and (tree / "AGENTS.md").read_text().strip() in agents_text,
        "skills_sha256": hashlib.sha256(norm(skills_text).encode()).hexdigest(),
        "skills": sorted(set(re.findall(r"^- ([\w:.-]+):", skills_text or "", re.M))),
    }
    (out / "meta.json").write_text(json.dumps(meta, indent=1))
    print(json.dumps({k: meta[k] for k in ("trial", "exit", "timed_out", "seconds", "changed_files")}))


if __name__ == "__main__":
    main()
