# Send and reply from a record

Status: implemented locally
Dependencies: 02, 04, 06

Mail.send (membership, scope, never-log, send limit, MIME, messages.send; one tx-level helper writes email_message + activity + outbound_email and returns the txid). Composer as a create sheet (?create=email, ⌥⇧E), TanStack Form, useMutation, ⌘Enter. Reply keeps threadId + In-Reply-To/References. Per-email Log toggle and association picker.
