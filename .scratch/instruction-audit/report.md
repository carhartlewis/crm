# Instruction audit: report

2026-12-06. Supersedes `status.md` and `experiment/report.md` (v1 was blocked at the runner gate; no v1 trial ran).

## 1. Inventory

`inventory.md` lists every tracked agent-facing text file and its byte size: 341 files, 2,089,085 bytes, no Cursor rules. `.claude/skills` contains only symlinks to `.agents/skills` and is not counted twice. The v1 `inventory.json` double-counted the symlinks (3.7 MB of skills), so it was removed.

| Group | Files | Bytes | Injected per session? |
|---|---:|---:|---|
| `.agents/skills` (31 vendored skills) | 160 | 838,144 | catalog only (≈9.5 KB of descriptions) |
| `.scratch/*` specs, issues, research | 89 | 774,596 | no |
| `docs/adr` | 61 | 255,250 | no |
| `apps/agent` product prompts (eve, not repo guidance) | 8 | 71,885 | no (product runtime) |
| root `AGENTS.md` | 1 | 66,731 → **3,183** | yes, **but Codex injects only the first 32 KiB** |
| `GLOSSARY.md`, `docs/*.md`, `docs/agents` | 5 | 49,552 | no |

Claim classification of the root AGENTS.md (`agents-claims.json`, 264 clauses, each checked against the code): restates code 110, judgment 90, already enforced 37, enforceable 19, stale 8. ADRs and specs are dated decision records, classified at file level: they are human history that agents read on demand, not instructions.

## 2. Enforced instead of written

New checks, each with positive and negative probes:

| Rule (was prose) | Now |
|---|---|
| No server-only entry points in `apps/web` | `comp/no-server-imports` (Oxlint) |
| Never import another workspace's `src/` | `comp/no-cross-workspace-src` (Oxlint) |
| Carbon per-icon modules only | `no-restricted-imports` now also bans the `@carbon/icons` bucket |
| No authored `.js/.mjs/.cjs` | `tools/repository-policy.test.ts` |
| Never `ease-in` | `tools/repository-policy.test.ts` |
| `packages/core` never reads env | `tools/repository-policy.test.ts` |
| No Vite / ioredis / redis (API, packages) / Trigger.dev | `workspacePolicyProblems` |
| No two hotkeys share a key | `apps/web/src/lib/shortcuts.test.ts` |
| Every gateway tool states `readOnlyHint`, every write `destructiveHint` | `apps/api/src/services/comp-tools.test.ts` |
| Agents skip the typecheck (eval failure mode, below) | `check-types` job in `lefthook.yml` pre-commit |

Also: a declaration-only package (`packages/typescript-config`) no longer fails the policy test, and the flaky pentest lease test uses the injected clock only. `bun run check` passes (3,401 tests, 0 failures).

## 3. Ablation (preregistration: `experiment-v2/preregistration.md`)

The runner was Codex `gpt-6-astra` (medium effort), with a fresh `CODEX_HOME` and `HOME` per trial and plugins, apps and skill search turned off. The only text that varied was the worktree's own AGENTS.md and `.agents/skills`. The runner checked each trial's session log: the injected AGENTS.md was a prefix of its arm's file, and the skills catalog hash was the same for all trials of an arm. Arm commits differed from the base only in instruction files (`raw/arm-*-diff.txt`). There were 18 trials, all valid, with 0 leaks outside the worktree and no re-runs. The judge was Claude Sonnet 5.5, given anonymised diffs and probe results only, and its output was frozen before unblinding.

| Task | A full | B domain only | C minimal | Median input tokens A / B / C |
|---|---|---|---|---|
| T1 workspace slug | 98 98 98 → **98** | 98 98 91 → **98** | 98 98 98 → **98** | 467k / 227k / 431k |
| T2 record table | 97 97 98 → **97** | 96 91 89 → **91** | 96 97 97 → **97** | 507k / 226k / 521k |

All 18 trials scored 80/80 on the hidden probes. The differences came from the gates and from the judge.

**Where text helped:** one line. "Run `bun run check` after changes" is in A and C but not in B (it was in the engineering section). 12 of 12 A and C trials ran the typecheck; 0 of 6 B trials did. 3 of those 6 B trials left a type error or a lint error. B's lower token count comes from doing less work, not from efficiency.

**Where text did not help:** 62 KB of domain and architecture prose (B vs C: B never scored higher, and scored 6 lower on T2). The 31 skills: 0 of 18 trials opened a SKILL.md. ADRs, GLOSSARY and `.scratch` specs: 0 of 18 trials opened them.

**Opened, not just present:** A trials opened `docs/engineering.md` (5 of 6) and ran `intent list` (6 of 6). B and C trials ran `cat AGENTS.md` in 8 of 9 trials, and B trials used `sed` to read past the 32 KiB cut. A trials never read past it, so about 34 KB of the old root file never reached an A worker.

**Prune rule applied:**
1. A−B (engineering text and skills): A ≥ B+2 on T2 (97 vs 91) and within 2 on T1. **Kept.** The whole gain comes from the `bun run check` line, which C also has, and A = C on both tasks. The rest of the group earned nothing measurable but passed as a group, so it stays. It was then pruned by step 2: enforced and restated clauses removed.
2. B−C (domain section): B never beats C by 2 points. **Deleted** from the root (62 KB). The old file is kept in `AGENTS.before.md`, and each judgment clause with a ≤25-word rewrite is in `agents-claims.json`.
3. ADRs, GLOSSARY and specs: not deleted (decision records). The root keeps a two-line pointer to them, because that pointer is part of the kept group.
4. Recurring failure (skipped typecheck, 3 of 6 B trials) is now a pre-commit check, not new prose.

## Limits

- Two bounded tasks, both in `packages/core`, with n=3 per arm. Neither task exercised web UI, hub, sync or security rules. Deleting the domain section is what the preregistered rule demanded; it is not evidence that rules such as "never write derived columns outside the hub writers", "credentials never reach a log" or "never reset a database" are worthless. They are listed as judgment in `agents-claims.json`. Run a targeted task before relying on their absence, and turn them into tests where possible: the claims file names 19 enforceable candidates.
- One worker model (Codex). Claude Code reads `CLAUDE.md`, not `AGENTS.md`, unless a harness injects it.
- The judge's spread was small (14–18 of 20). A 2-point margin is near judge noise, so the decisions above rest on the gate failures, not on judge scores.
- `apps/agent/shared/website-rules.md` is a product prompt that copies old AGENTS.md sections. It was not changed.
