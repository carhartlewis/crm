# Capture pipeline: capture step, captures API, hashes, stamped copy, manifest

Status: resolved

Spec sections 4 (Step, Who captures, Upload, What the API does, Manifest, Table, Storage).

- Add `capture` to `BROWSER_ACTIONS` as a reading step; worker, desktop main (`native-browser/cdp.ts`) and the tool description handle it.
- `evidence_capture` table and migration; `cap_` and `ecp_` id prefixes.
- `POST /api/evidence/captures`: hash, receive time, original, stamped copy, manifest.
- Tests: hash and manifest from fixed bytes and an injected clock; a capture while the person has control is refused.
