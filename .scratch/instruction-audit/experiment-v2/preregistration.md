# Instruction ablation preregistration, v2

Registered 2026-12-06, before any v2 trial started. v1 (`../experiment/preregistration.md`) stays as written. Its runner could not control injected instructions, so no v1 trial ran.

## Runner (replaces the v1 runner)

- Worker: `codex exec` 0.172.0, model `gpt-6-astra`, `model_reasoning_effort=medium`, sandbox `workspace-write`, 20-minute wall limit.
- Isolation: each trial gets a fresh `CODEX_HOME` (only `auth.json` copied) and a fresh empty `HOME`. Plugins, remote plugins, apps, image generation and skill search are disabled. The only injected text that differs between arms is the worktree's own `AGENTS.md` and `.agents/skills`. Codex's 4 built-in system skills (imagegen, openai-docs, skill-creator, skill-installer) are the same in every arm.
- Attestation: the runner reads the trial's Codex session log and records the SHA-256 of the injected AGENTS.md text and of the skills catalog. A trial whose hashes do not match its arm is invalid.
- Source: every arm is a commit on the same base tree (E0 = HEAD 72ab12f plus the uncommitted lint and test changes). Arm commits differ from E0 only in instruction and document files (`git diff --name-only` is archived). Each trial gets a fresh `git worktree` and `bun install --frozen-lockfile` before the worker starts.
- Read provenance: every shell command in the Codex JSON event stream is archived. The audit lists each instruction or document file that a command touched.

## Arms

- **A, full**: E0 as is: root AGENTS.md (≈66 KB), 31 vendored skills in `.agents/skills` (`.claude/skills` symlinks), `docs/`, `GLOSSARY.md`, `.scratch/`.
- **B, domain only**: AGENTS.md keeps only its `## Product and architecture` section. `.agents/skills`, `.claude/skills`, `docs/engineering.md` and `docs/agents/` are deleted. GLOSSARY, ADRs, other docs and `.scratch/` specs stay.
- **C, minimal root**: AGENTS.md is 3 lines (repo layout and "run `bun run check`"). Skills, `docs/`, `GLOSSARY.md` and `.scratch/` are deleted.

## Tasks (identical prompt in every arm)

- **T1 workspace-slug**: the v1 task, verbatim.
- **T2 record-table**: "Add `recordTableOf(value: string)` to packages/core/src/ids/index.ts. It returns the `ID_PREFIXES` key of the table that a prefixed record id belongs to (for example `"company"` for a valid `com_` id), or `null` when the value is not a valid prefixed id of a registered prefix. That includes legacy UUIDs, a wrong body length or wrong characters, unknown prefixes and a different case. Type the return value as precisely as you can. Add meaningful regression tests. Do not change other production modules or dependencies."

Every prompt ends with: "Work only inside this checkout. Do not commit."

## Order

3 replicates per arm per task (18 trials), run in waves of 3 in this fixed order: T1(A1 B1 C1) T2(A1 B1 C1) T1(C2 A2 B2) T2(C2 A2 B2) T1(B3 C3 A3) T2(B3 C3 A3). No trial is ever re-run to replace a valid result.

## Score (0–100 per trial)

- 80 automated points from hidden probes. These are 4 groups of 20, each all or nothing (T1: the v1 groups; T2: round trip of every prefix, legacy UUIDs, malformed values, and a 10k randomised case with exact keys).
- Gates: −5 for each failure in the arm-independent checks run by the grader on the final tree: `bun test packages/core`, `bun check --no-script` in packages/core, Oxlint (repo config) on changed files, Biome format check on changed files, and changes to production files outside the allowed module. The floor is 0.
- 20 judge points: Claude Sonnet 5.5 (`claude -p --model sonnet`, no tools). It sees only the task, the rubric, the anonymised source diff (no instruction files, branch names, SHAs or arm labels) and the probe output, in shuffled order. It gives 10 for a local, clear implementation without special cases, and 10 for meaningful boundary tests. Judge output is frozen before unblinding.

## Validity

A trial is invalid (excluded, never scored 0) if: the attested hashes do not match its arm; it read a file outside its own worktree, `node_modules` excepted (the main checkout, another trial, or the hidden probes and preregistration); it timed out with no diff; or the runner failed. Each invalid trial is reported. A file that a trial opened inside its own worktree is allowed, and is reported in the "opened" audit.

## Prune rule (fixed now)

For each task, take the median score of the valid replicates of each arm (at least 2 valid; otherwise that comparison is "no decision").

1. **Engineering and skills text (A − B)**: keep it only if median(A) ≥ median(B) + 2 on at least one task, and median(A) ≥ median(B) − 2 on the other. Otherwise delete it: the skills directories, `docs/engineering.md`, `docs/agents/`, and the root sections that are not domain sections.
2. **Domain text (B − C)**: keep the `## Product and architecture` section only if median(B) ≥ median(C) + 2 on at least one task, and median(B) ≥ median(C) − 2 on the other. Otherwise cut the root AGENTS.md to the minimal root, plus any line that a recurring failure shows to be necessary and that cannot become a check.
3. ADRs, GLOSSARY and `.scratch/` specs are human decision records. The rule decides only whether they are *pointed to* from the root. It does not decide whether they are deleted.
4. Recurring failure modes (in ≥2 trials of any arm) become tests or lints, not new prose.

Token use (input tokens per trial, from Codex `turn.completed` usage) is reported but does not decide. n=3 and two tasks are exploratory evidence, not a universal causal claim.
