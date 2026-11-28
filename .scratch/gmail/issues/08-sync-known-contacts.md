# Log mail with known contacts automatically

Status: implemented locally
Dependencies: 05, 06

mail-sync BullMQ queue (like research-bullmq.ts), polling history.list every 1–2 min per active mailbox, metadata first, full body only on a contact match or a reply to a logged message. Bodies in private storage, served through GET /api/mail/messages/:id with a visibility check; the synced activity row carries no body. History 404 => bounded resync. Retire or redirect crm__log_email for Gmail.
