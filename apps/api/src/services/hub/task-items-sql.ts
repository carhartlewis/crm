/**
 * The open records of the hub's tasks as rows (ADR 0059): one row per item of an open kind task,
 * shaped like the per-record task rows from before it. Tests and scripts read from it with
 * `FROM ${OPEN_TASK_ITEMS} task`. `id` is the kind task's id.
 */
export const OPEN_TASK_ITEMS = `(SELECT t.id, t.workspace_id, t.producer, 'open' AS status,
    i->>'ref' AS subject_ref, i->>'title' AS title, i->>'closes_when' AS closes_when,
    i->>'assignee_user_id' AS assignee_user_id, (i->>'due_at')::timestamptz AS due_at,
    i->>'priority' AS priority, (i->>'opened_at')::timestamptz AS created_at,
    i->>'control_id' AS control_id, i->>'evidence_id' AS evidence_id, i->>'risk_id' AS risk_id,
    i->>'person_id' AS person_id, i->>'vendor_id' AS vendor_id, i->>'policy_id' AS policy_id
  FROM task t CROSS JOIN LATERAL jsonb_array_elements(t.items) AS i
  WHERE t.status IN ('open', 'in_progress') AND starts_with(t.subject_ref, 'kind:'))`;
