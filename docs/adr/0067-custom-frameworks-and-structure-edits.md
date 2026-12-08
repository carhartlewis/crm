# 0067: Custom frameworks, custom controls and agent-driven structure edits

**Status:** accepted (2026-12). Supersedes parts of [0053](0053-comp-ai-compliance-platform.md)
(SCF is the only source of frameworks and controls) and [0054](0054-compliance-hub.md) (members
cannot change what a framework requires). The list is under "What this supersedes".

## Context

Every framework, requirement, requirement link, control and evidence item is a copy of the SCF
catalog (0053). Only adoption writes them. A workspace cannot add its own framework, such as an
internal security standard or a customer's questionnaire. It cannot change a framework to fit how
it works, add a control that SCF does not have, or tie a task to a requirement.

We want the chat agent to do this work, for any framework, catalog or custom.

## Decision

- **Rows have a source.** `framework`, `requirement`, `requirement_control`, `control` and
  `evidence` get `source`: `catalog` (from adoption) or `custom` (from a member or the agent).
- **Custom frameworks** have no release and no focal documents, a key `custom-<slug>`, and the
  `leaf` score unit. Restore goes through adopt by key, like catalog frameworks.
- **Custom controls** keep their code in `control.scf_id`, which now means "the control's code".
  A custom code never has the shape of an SCF id. Signals and source links keep keying on that
  column, so a custom control works with policies and risks without a new key.
- **Catalog frameworks are fully editable.** Members and the agent can change, remove and
  restore catalog requirements, unlink catalog controls, and change catalog controls and
  evidence items. `edited_at` marks a changed catalog row and `removed_at` marks a removed
  requirement or link. Adoption, restore and a release move never overwrite an edited row and
  never bring back a removed one.
- **No hard deletes.** Removing a requirement or a link sets `removed_at`. Readers that decide
  scope, claims or score skip removed rows.
- **`mapped` means "has a live link"**, and one rescore function sets `mapped` and `scored` for
  a framework after every structure change.
- **Owners and admins** make structure changes, as they adopt and archive frameworks. Members
  still change control status, owners and notes, add proof and create tasks.
- **The agent drives it.** Every structure change is a `comp__` tool. Removals are destructive,
  so Auto asks first. The web app shows custom and edited structure but has no edit forms yet.
- **Tasks** can link a framework or a requirement.

The details are in [`.scratch/custom-frameworks/spec.md`](../../.scratch/custom-frameworks/spec.md).

## What this supersedes

- 0053, "SCF 2026.3 with STRM 2026.3 is the one control catalog" and "A framework is an STRM
  focal document": the catalog stays the one _catalog_, but a workspace can also hold custom
  frameworks and controls. A framework is a focal document or a custom framework.
- 0053, the score rule: strength × weight still applies. Custom links and controls carry their
  own strength and weight (defaults 10 and 5).
- 0054, "Signals key on the SCF control id": they key on the control's code, which is the SCF id
  for catalog controls.
- 0054, "Members cannot edit the hub's rules": still true for the hub's rules. Owners and admins
  can now edit a framework's requirements and links, which decide what the rules count.

## Consequences

- Adoption has guards on every upsert, and a later change to adoption must keep them.
- Rule adapters still target SCF ids only. A custom control passes through its status and proofs
  or a policy or risk link, not through person, device or vendor checks.
- A trust center can list custom frameworks. What a workspace claims is its own choice.
- Readers of `requirement_control` must skip removed links. A new reader that forgets to does not
  fail; it counts a removed link, so tests cover each reader.
