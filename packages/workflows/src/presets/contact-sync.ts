import type { WorkflowPreset } from "../presets.ts";

/** Runs with the triggering member's connected apps. An event follows contact research so
 * the lookup can use an address found during research. A member can also run it on demand. */
function contactSync(kind: "calendar" | "mail"): WorkflowPreset {
  const calendar = kind === "calendar";
  const source = calendar ? "calendar" : "mail";

  const description = calendar
    ? "Log meetings with a contact from the member's connected calendar."
    : "Log conversations with a contact from the member's connected mail apps.";

  const task = calendar
    ? "Read the primary Google Calendar with comp__list_calendar_events. Use other connected calendar or meeting apps when needed. Find events with the exact attendee address and log each matching meeting by its provider event ID. Do not read email or change calendar events."
    : "Use only connected third-party mail apps. Find conversations with the exact contact address. Log each thread by its provider thread ID. Leave first-party Google Mail to mailbox sync. Never send mail or change the mailbox.";

  const fields = [
    { name: "contact_id", description: "The CRM contact." },
    { name: "email", description: "The contact's email address." },
  ];

  return {
    key: calendar ? "sync-calendar" : "sync-connected-mail",
    version: calendar ? 3 : 2,
    name: calendar ? "Sync calendar meetings" : "Sync connected mail",
    description,
    concurrency: 2,
    definition: {
      nodes: [
        {
          key: "contact",
          name: "Read the contact",
          label: "Match by email address",
          kind: "read",
          inputs: [],
          outputs: fields,
          tools: [{ kind: "comp", tool: "get_contact" }],
          code: `export default async function ({ inputs, comp }: Step) {
  const id = inputs.event?.subjectId ?? inputs.manual?.contact_id;
  if (!id) return comp.skip("No contact selected.");
  const contact = await comp.tools.get_contact({ id });
  if (contact.archivedAt || !contact.email) return comp.skip("No active contact with an email address.");
  return { contact_id: contact.id, email: contact.email };
}`,
          agent: null,
          each: null,
        },
        {
          key: "sync",
          name: calendar ? "Log meetings" : "Log mail threads",
          label: description,
          kind: "agent",
          inputs: fields,
          outputs: [{ name: "summary", description: "The sync result." }],
          tools: [],
          code: null,
          each: null,
          agent: {
            skill: "sync-email-calendar",
            task: `Sync ${source} for contact {{inputs.contact_id}} at {{inputs.email}}. ${task} If the member has no matching app, report that. Return a summary with the number logged.`,
            returns: [{ name: "summary", type: "string", description: "The sync result." }],
            permissionMode: "auto",
            timeout: "10m",
          },
        },
      ],
      edges: [
        { from: "trigger", to: "contact" },
        { from: "contact", to: "sync" },
      ],
      triggers: [{ type: "event", event: "contact.researched", enabled: true }],
      manual: {
        input: [
          { name: "contact_id", type: "string", description: "Contact to sync.", required: true },
        ],
        subject: { kind: "contact", from: "contact_id" },
        dedupe: true,
      },
    },
  };
}

export const syncCalendar = contactSync("calendar");
export const syncConnectedMail = contactSync("mail");

export const syncGoogleMail: WorkflowPreset = {
  key: "sync-google-mail",
  version: 2,
  name: "Sync Google Mail",
  description:
    "Log messages with known contacts and replies to logged conversations from each connected mailbox.",
  concurrency: 2,
  definition: {
    nodes: [
      {
        key: "sync",
        name: "Sync mailbox history",
        label: "Log matching conversations",
        kind: "write",
        inputs: [],
        outputs: [{ name: "logged", description: "Messages processed." }],
        tools: [{ kind: "comp", tool: "sync_google_mail" }],
        agent: null,
        each: null,
        code: `export default async function ({ inputs, comp }: Step) {
  return comp.tools.sync_google_mail({ owner: inputs.event?.subjectId });
}`,
      },
    ],
    edges: [{ from: "trigger", to: "sync" }],
    triggers: [{ type: "event", event: "mailbox.sync_due", enabled: true }],
    manual: { input: [], subject: null, dedupe: true },
  },
};
