# Custom frameworks and structure edits

Status: built (2026-12-07). Decision: [ADR 0067](../../docs/adr/0067-custom-frameworks-and-structure-edits.md).

## 1. Summary

The chat agent builds and changes the structure of a workspace's compliance program:

- It creates **custom frameworks** that do not come from the SCF catalog.
- It adds, changes, removes and restores **requirements** on any framework, catalog or custom.
- It links and unlinks **controls** on any requirement. A control is an SCF control (the agent
  can pull one from the catalog) or a **custom control** that the agent creates.
- It adds **evidence items** to controls, and links and unlinks them.
- It ties **tasks** to a framework or a requirement.

Owners and admins make these changes. The agent does all edits through `comp__` tools. The web
app shows the result correctly, but has no edit forms (a later change can add them).

An edit is never undone by a restore, by adopting another framework, or by a catalog release
move. Nothing is hard deleted: requirements and links are removed with a mark and can be
restored.

## 2. Terms

- **Source**: where a row comes from. `catalog` rows come from the SCF catalog through adoption.
  `custom` rows come from a member or the agent. Frameworks, requirements, requirement links,
  controls and evidence items have a source.
- **Custom framework**: a framework with source `custom`. It has no release and no focal
  documents. It scores by `leaf` (spec 7.3 of the compliance hub).
- **Custom control**: a control with source `custom`. Its code is in `control.scf_id` (the
  column holds "the control's code": an SCF id for catalog controls, a custom code otherwise).
- **Edited**: a catalog row that a member or the agent changed. Adoption never overwrites it.
- **Removed**: a requirement or a requirement link with `removed_at` set. Readers skip it. A
  restore clears the mark.

## 3. Data model (one migration, `custom_frameworks`)

Every new value set is a text column listed in `COMPLIANCE_SETS`. The new value sets and helpers are in `@comp/core/compliance`: `SOURCES`, `CUSTOM_LINK_DEFAULTS`, `CUSTOM_CONTROL_WEIGHT`, `CUSTOM_DOMAIN`, `CONTROL_CADENCES`, `isCustomControlCode`, `nextCustomControlCode`, `customFrameworkKey` and `customEvidenceCode`. `CONTROL_CADENCES` is not in `COMPLIANCE_SETS`, because `control.cadence` has no CHECK.

Three CHECKs tie a row's source to its catalog column: `framework` and `control` have `(source = 'catalog') = (release_id IS NOT NULL)`, and `requirement` has `(source = 'catalog') = (catalog_id IS NOT NULL)`.

`framework`:

- `source text not null default 'catalog'` (`catalog` or `custom`).
- `release_id` becomes nullable. A catalog framework always has one; a custom one never has one.
- `description text` (nullable).
- A custom framework's `key` is `custom-<slug of its name>`, with `-2`, `-3` … on a collision,
  so it matches the event key pattern and never collides with a `FRAMEWORKS` key. It never
  changes after creation.
- A custom framework has `fdis = '{}'`, `score_unit = 'leaf'` and `profiles = '{}'`.

`requirement`:

- `source text not null default 'catalog'`.
- `catalog_id` becomes nullable. A catalog requirement has one; a custom one has none. The
  unique key `(framework_id, catalog_id)` stays (nulls are distinct).
- `edited_at timestamptz` (nullable): set when a member or the agent changes `code`, `name`,
  `text` or `parent_code`.
- `removed_at timestamptz` (nullable).
- A new code, a changed code, or the code of a restored custom requirement must not match
  another live requirement of the same framework (checked by the service). A restored catalog
  requirement is not checked, because catalog codes can repeat across focal documents.
- `parent_code` must name a live requirement of the framework (or one in the same batch), and
  never the requirement itself. A changed code carries the requirements under it (removed ones
  too); a catalog child that moves is marked edited. When another live requirement keeps the old
  code (catalog codes repeat across focal documents), the children stay where they are.

`requirement_control`:

- `source text not null default 'catalog'`.
- `edited_at timestamptz`: set when a member or the agent changes the relationship or strength
  of a catalog link.
- `removed_at timestamptz`.
- `CHECK (strength BETWEEN 1 AND 10)`.

`control`:

- `source text not null default 'catalog'`.
- `release_id` becomes nullable (custom controls have none).
- `edited_at timestamptz`: set when a member or the agent changes `name`, `description`,
  `question`, `weight` or `cadence`.
- `CHECK (weight BETWEEN 1 AND 10)`.
- A custom control's code (in `scf_id`) matches `^[A-Z0-9][A-Z0-9._-]{1,31}$`, never has the
  shape of an SCF id (`^[A-Z]{3,4}-[0-9]{2}(\.[0-9]+)*$`), and is not an SCF id in any release.
  Without a code from the caller, the service makes `CUSTOM-<n>`, counting up from the highest
  `CUSTOM-<n>` the workspace holds.
- A custom control's `domain_code` is `CUSTOM` or an SCF domain code (from any release) the
  caller names.
- A custom control's default weight is 5.

`evidence`:

- `source text not null default 'catalog'`.
- `edited_at timestamptz`: set when a member or the agent changes `name`, `description` or
  `frequency` of a catalog item.
- A custom item's code is `E-<domain>-C<n>` (such as `E-IAC-C1`), where `<domain>` is the
  domain code of its first control. ERL codes never end in `C<n>`, so they never collide, and
  `list_evidence` groups it by domain as today. `customEvidenceCode` takes the domain as given;
  the service passes the first control's `domain_code`.

`evidence_control` has no `removed_at`. Unlinking an evidence item deletes the join row. So that
adoption never brings it back, adoption adds a link only when its copy created the item or the
control (section 4).

`task`:

- `framework_id text` and `requirement_id text`, nullable, foreign keys with `ON DELETE SET NULL`,
  like `control_id`. Both sync with the task (the task shape syncs every column).
- The service checks both against the workspace. A requirement must belong to the framework named
  with it, and a requirement alone sets its framework. On update, a requirement left out stays
  only while the framework stays the same, and `null` clears both. The core `CreateTask` and
  `UpdateTask` schemas take both, so the HTTP routes pass them through.

## 4. Adoption keeps edits

`copyFramework` and adoption change as follows:

- The requirement upsert updates a row only when `edited_at IS NULL`. It never changes
  `removed_at` or `source`.
- The requirement link insert skips requirements with `removed_at` set. Its upsert updates a link
  only when `edited_at IS NULL AND removed_at IS NULL AND source = 'catalog'`.
- The control upsert updates a row only when `edited_at IS NULL AND source = 'catalog'`.
- The evidence upsert updates a row only when `edited_at IS NULL AND source = 'catalog'`.
- An `evidence_control` row is added only when this copy created the item or the control
  (`RETURNING (xmax = 0)`), so an unlinked pair stays unlinked. As a side effect, a release move
  that adds a new ERL-to-control pair where both rows already exist does not add that link.
- The control and evidence copy is one function, `copyCatalogControls`. Adoption uses it, and so
  does `linkControls` when it pulls in an SCF control.
- After the copy, adoption runs the framework rescore (section 5).
- The hub's catalog release (`workspaceRelease`, for Jev candidates and vendor-finding links)
  reads only active catalog frameworks.
- Restore of an archived custom framework goes through `adopt` with its key: it sets the row
  `active` again, copies nothing, rescores it and emits `framework.adopted`.

## 5. Mapped and scored

One function, `rescoreFramework(tx, workspaceId, frameworkId)`, sets `mapped` and `scored` for
every requirement of a framework after any change to its requirements or links. Its pure part is
`rescore.ts` and its Postgres part `rescore-pg.ts`, in `apps/api/src/domains/compliance/`. It
replaces the SOC 2-only rescore: adoption, `updateProfiles` and every structure write call it.

- `mapped` is true when the requirement is live and has at least one live link.
- A removed requirement has `mapped = false` and `scored = false`.
- `scored` comes from `scoredRequirementIds` over the live requirements, with each parent found
  from `parent_code` among the live requirements of the framework. A catalog framework uses its
  `FRAMEWORKS` entry and SOC 2 profiles. A custom framework uses `score_unit = 'leaf'`.
- A `criterion` framework (SOC 2) reads a catalog requirement's profile and point of focus from
  its catalog code, so a changed code never moves it in or out of the score. A custom requirement
  there has no trust services category, so it counts whenever it is mapped.

The score functions do not change. Every reader of `requirement_control` that decides scope,
claims or score skips removed links and removed requirements: `in_scope`, trust claims,
`frameworkScoreIn`, `weakest`, a control's frameworks, the `controls` read filtered by framework,
the web score and the framework sheet. The listener-side `frameworkControls` still returns
removed links too: it decides which controls to recompute, and a control whose link was removed
must be recomputed so it leaves scope.

## 6. Writes

The writes are the `Structure` service in `apps/api/src/domains/structure/`, with a
`StructureStore` port and a Postgres adapter split by frameworks, requirements, links, controls
and evidence. All writes are owners and admins only (`requireManager`) and run in one transaction
with their event. A write to a framework's requirements or links first takes that framework's
structure lock (an advisory lock, also taken by `rescoreFramework`), so writes to one framework
run one after the other. It then locks the controls it touches, then rescores. A write that picks
or checks a custom control or evidence code takes the workspace's code lock first. After a change to
links or evidence links, the write runs `recomputeControls` for every control it touched (as the
evidence store does), so `in_scope`, state and evidence status are right at once. Writes never set
the hub's derived columns themselves. A write to an archived framework fails with the message
`updateProfiles` uses.

Changing a custom control's code also moves its `control_signal` and `source_control_link` rows
to the new code, through the columns library (`hub/writers/columns/code-columns-pg.ts`), so the
one-writer rule holds.

Pulling in an SCF control through `linkControls` copies it and its evidence items from the
workspace's catalog release (`workspaceRelease`). It does not provision policy templates or
catalog risks; that stays adoption's job.

Each write returns its txid with its result: `createFramework` gives `{id, key, requirement_ids}`,
`linkControls` gives `{controls: [{id, code}]}`, `createControl` and `addEvidenceItem` give
`{id, code}`, and the others give `{updated}`, `{removed}`, `{restored}` or `{unlinked}`.

| Write | Event |
|---|---|
| Create a custom framework, with optional first requirements | `framework.adopted` |
| Change a framework's name or description | `framework.changed` (`details`) |
| Add requirements (custom) to any framework | `framework.changed` (`requirements`) |
| Change a requirement's code, name, text or parent | `framework.changed` (`requirements`) |
| Remove or restore a requirement (its links follow: removing marks its live links with the same time; restoring clears the links with that time) | `framework.changed` (`requirements`) |
| Link controls to a requirement (by control id, custom code or SCF id; an SCF control not yet in the workspace is copied from the catalog with its evidence items), or change a link's relationship or strength | `framework.changed` (`links`) |
| Unlink a control from a requirement | `framework.changed` (`links`) |
| Create a custom control | `control.updated` (`definition`) |
| Change a control's name, description, question, weight or cadence (and the code of a custom control) | `control.updated` (`definition`) |
| Add a custom evidence item to one or more controls | `control.updated` (`evidence`) for each control |
| Change an evidence item's name, description or frequency | `control.updated` (`evidence`) for each linked control |
| Link or unlink an evidence item and a control | `control.updated` (`evidence`) |

`framework.changed` is a new internal event with payload `{ key, change }` where `change` is
`details`, `requirements` or `links`. `control.updated`'s `change` gains `definition` and
`evidence`. `@comp/core/events` exports `FRAMEWORK_CHANGES` and `CONTROL_CHANGES`. The
control-state listener, the trust-claims listener and the score-history listener react to
`framework.changed` as they react to `framework.adopted`. Their versions went to 2, 4 and 2, so
their check presets move too.

New link defaults: relationship `equal`, strength 10.

## 7. Agent tools

All `comp__` tools, owners and admins only, in `compliance-tools-structure.ts`. The writes sit
in the work list after `update_framework_profiles`; the removals sit in the records list after
`archive_framework`. Removal and unlink tools are `destructive`, so Auto asks first. Every other
write is a plain change. Answers leave out the txid.

Workflow steps get `list_requirements` but none of the 13 structure writes (`fromWorkflow`). A
step's writes are granted up front from `readOnlyHint`, so a destructive flag never makes anyone
confirm, and an unattended step could remove requirements or links. `adopt_framework` and
`archive_framework` stay available to steps.

| Tool | R/W | Destructive |
|---|---|---|
| `list_requirements(framework, include_removed?)` | R | |
| `create_framework(name, description?, requirements?)` | W | |
| `update_framework(id, name?, description?)` | W | |
| `add_requirements(framework_id, requirements)` (each: `code`, `name?`, `text?`, `parent_code?`, `controls?`) | W | |
| `update_requirement(id, code?, name?, text?, parent_code?)` | W | |
| `remove_requirement(id)` | W | yes |
| `restore_requirement(id)` | W | |
| `link_controls(requirement_id, controls)` (each: `control`, `relationship?`, `strength?`) | W | |
| `unlink_control(requirement_id, control_id)` | W | yes |
| `create_control(name, description, code?, domain?, weight?, cadence?, question?)` | W | |
| `update_control_definition(id, name?, description?, question?, weight?, cadence?, code?)` | W | |
| `add_evidence_item(control_ids, name, frequency, description?)` | W | |
| `update_evidence_item(id, name?, description?, frequency?, add_control_ids?)` | W | |
| `unlink_evidence(evidence_id, control_id)` | W | yes |

`list_requirements` takes a framework id or key and returns each requirement's id, code, name,
`parent_code`, source, removed, mapped, scored and live links (control id, code, name, source,
relationship, strength). Inputs use the core value sets, and strength and weight are whole numbers
from 1 to 10. A control in `link_controls` is a control id, a control code or an SCF id.

`create_task` gains `framework_id?` and `requirement_id?`. `list_frameworks` returns `source` and
`description`. `adopt_framework` restores an archived catalog or custom framework by its key,
keeping every edit. `get_control` takes a control's code: an SCF id or a custom code.

The eval `apps/agent/agents/comp/evals/structure/custom-framework.eval.ts` checks that the agent
builds a framework in one `create_framework` call, links a control in a second turn, and never
archives a framework or removes a requirement. It runs with `COMP_EVAL_EVIDENCE=1`.

## 8. Web (show only)

- Framework sheet: skips removed requirements and links; says "No control" for a requirement
  without a live link; shows the framework's description when it has one; labels the code column
  "Code"; loads requirement text from the API for every requirement, with the app's default
  30-second staleness instead of caching it forever.
- Removed rows are filtered in the pure helpers (`score.ts`, and `isLive`, `frameworksByControl`,
  `controlsOfFramework` and `mappingsOfControl` in `derive.ts`) and in the framework sheet's
  requirement list. The `useRequirements` and `useRequirementControls` hooks still return removed
  rows, so a new reader must use `isLive` or those helpers.
- Control sheet: its header already shows the code. The web never reads SCF objectives, and the
  API returns none for a custom control. Its Frameworks tab uses `mappingsOfControl`.
- Settings → Frameworks: lists custom frameworks in "Your frameworks" with a "Custom ·" prefix;
  Restore adopts by key for both, and its toast says "<name> restored".
- Every view that shows `scf_id` shows it as the control's code. Copy that says "SCF id" says
  "code" where custom controls can appear. `ControlLink`'s prop is `code`.
- The link editor for vendor findings and customer requirements keeps its SCF wording and offers
  only catalog controls and evidence items (`isLinkTarget`), because the API's
  `checkLinkTargets` accepts only those.
- Tasks show their framework or requirement link. The Tasks table's Frameworks column and filter
  show the task's own framework (if active), then its control's frameworks (`taskFrameworks`).
  The task sheet's Links show Framework and Requirement. They read the synced `Task` row, so
  `RecordTaskRow` did not change.

## 9. Not in this change

- Web edit forms.
- Custom controls as targets of rule adapters (person checks, devices, vendors). Custom controls
  pass through status and proofs; they can still be linked to policies and risks.
- Hard deletes of any row.
- Custom controls and custom evidence items as targets of vendor-finding and customer-requirement
  links. `list_evidence` gives no `shows` text for a custom item.
- A "removed" mark on a task whose requirement was removed. The task sheet still shows the link.
- A Tasks tab on the framework sheet.
- A shorter staleness for the control detail query (5 minutes), so an agent edit to a control's
  description or question can take that long to show on an open control sheet.
