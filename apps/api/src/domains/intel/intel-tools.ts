import { CONTACT_FACT_FIELDS, FACT_BANDS } from "@comp/core/records";
import type { FactOutcome } from "@comp/core/records";
import { DateTime, Effect, Schema } from "effect";
import { type AgentTool, answer, refuse, run, tool } from "../comp-tools/agent-tool.ts";
import type { ToolMemory } from "../comp-tools/memory-tools.ts";
import type { IntelService } from "./intel.ts";
import { contactResearch, dealResearch } from "./intel-research-text.ts";
import type { AgentCaller } from "../memory/memory.ts";

/**
 * The agent's research and sync tools (ADR 0024): it judges, the CRM stores. Research marks a
 * record's enrichment state, records contact facts (filled at once, ADR 0025), and writes a
 * contact brief or a deal brief, which also become the record's memory (ADR 0029); mail and
 * calendar sync logs one activity per thread or event.
 */

/** Where research is remembered: the record's research source in memory. */
export type ResearchMemory = Pick<ToolMemory, "research">;

const Text = (description: string) =>
  Schema.optional(Schema.NullOr(Schema.String)).annotate({ description });

const Count = (description: string) =>
  Schema.optional(Schema.NullOr(Schema.Number)).annotate({ description });

const Links = {
  contact_id: Text("The contact it involves, from comp__list_contacts (ctc_…)."),
  company_id: Text(
    "The company, from comp__list_companies (com_…). Filled from the contact or deal when left out.",
  ),
  deal_id: Text("The deal it is about, from comp__list_deals (del_…), when there is one."),
};

/** What the agent is told about each outcome, so it can say what it filled. */
const OUTCOME_NOTES: Record<FactOutcome, string> = {
  applied: "Saved on the contact.",
  proposed: "A member typed a different value; it waits on the contact's sheet for them.",
  kept: "A member's own value stays; nothing was changed.",
  too_unsure:
    "Not saved: too unsure (below 0.6, or an email or phone number that could not be checked).",
};

const FIELD_HELP = CONTACT_FACT_FIELDS.map((field) => field.column).join(", ");

const Lines = (description: string) =>
  Schema.optional(Schema.Array(Schema.String)).annotate({ description });

/** The record ids a log call names, as the service takes them. */
const links = (input: {
  contact_id?: string | null | undefined;
  company_id?: string | null | undefined;
  deal_id?: string | null | undefined;
}) => ({ contactId: input.contact_id, companyId: input.company_id, dealId: input.deal_id });

export function intelTools(
  intel: IntelService,
  caller: AgentCaller,
  memory: ResearchMemory,
): readonly AgentTool[] {
  const actor = { userId: caller.userId, activeWorkspaceId: caller.workspaceId };

  return [
    tool(
      {
        name: "record_contact_fact",
        description: `Record a value you found for one of a contact's fields (${FIELD_HELP}), with how sure you are. It fills the contact at once when you are sure (score 0.6 or more), the field is empty, or it replaces a value you wrote before. A value a member typed stays unless the evidence shows a real change; only then may a member be asked. Only record what a source says: give the page as \`source_url\` and quote it in \`evidence\`. For \`email\` and \`phone\`, pass what comp__find_email or comp__find_phone returned: the CRM checks the mailbox or line and that check, not your score, decides (a verified address or live line fills the contact; a bouncing address or dead line is refused). For \`image_url\`, pass the \`photoUrl\` comp__find_photo or comp__linkedin_profile returned; it is copied into the CRM.`,
        readOnly: false,
        input: Schema.Struct({
          contact_id: Schema.String.annotate({ description: "A contact id (ctc_…)." }),
          field: Schema.String.annotate({ description: `One of: ${FIELD_HELP}.` }),
          value: Schema.String.annotate({
            description: "The value; full URLs for profile links.",
          }),
          score: Schema.Number.annotate({
            description:
              "How sure you are, from 0 to 1: 0.9+ for their own profile or a match score of 90+, 0.6–0.9 for a good indirect source. Below 0.6 nothing is saved.",
          }),
          band: Schema.optional(Schema.Literals(FACT_BANDS)).annotate({
            description:
              "verified (a primary source such as their own profile), probable or possible. From the score when left out.",
          }),
          evidence: Schema.optional(Schema.Array(Schema.String)).annotate({
            description: "Short quotes from the sources that support it.",
          }),
          source_url: Text("The page it came from."),
          phone_type: Schema.optional(Schema.Literals(["mobile", "work", "other"])).annotate({
            description: "For a phone: the line type comp__find_phone gave.",
          }),
        }),
      },
      (input) =>
        run(
          intel
            .recordFact(actor, {
              contactId: input.contact_id,
              field: input.field,
              value: input.value,
              score: input.score,
              band: input.band,
              evidence: input.evidence,
              sourceUrl: input.source_url,
              phoneType: input.phone_type,
            })
            .pipe(Effect.map(({ id, outcome }) => ({ id, outcome, note: OUTCOME_NOTES[outcome] }))),
        ),
    ),
    tool(
      {
        name: "write_contact_brief",
        description:
          "Write or replace the short brief on a contact, shown as Background on their sheet: a two- or three-sentence narrative of who they are and what they own, plus their current role, tenure, previous roles, seniority, function and location. Only what sources say; leave out what you don't know.",
        readOnly: false,
        input: Schema.Struct({
          contact_id: Schema.String.annotate({ description: "A contact id (ctc_…)." }),
          narrative: Schema.String,
          current_role: Text("Such as VP of Engineering, Platform."),
          tenure: Text("Such as 4 years at Northwind Labs."),
          previous_roles: Schema.optional(
            Schema.Array(
              Schema.Struct({
                title: Schema.String,
                company: Schema.String,
                years: Text("Such as 2019–2022."),
              }),
            ),
          ),
          seniority: Text("Such as Executive, Director, Manager or Individual contributor."),
          function: Text("Such as Engineering, Finance or Sales."),
          location: Text("Such as San Francisco, US."),
          source_url: Text("The main page the brief came from."),
        }),
      },
      (input) =>
        run(
          intel
            .writeBrief(actor, {
              contactId: input.contact_id,
              narrative: input.narrative,
              sections: {
                currentRole: input.current_role,
                tenure: input.tenure,
                previousRoles: input.previous_roles,
                seniority: input.seniority,
                function: input.function,
                location: input.location,
              },
              sourceUrl: input.source_url,
            })
            .pipe(
              // The brief is also the contact's memory. Memory being off never fails the brief.
              Effect.tap(() =>
                DateTime.nowAsDate.pipe(
                  Effect.flatMap((now) =>
                    memory.research(caller, {
                      contactId: input.contact_id,
                      content: contactResearch(input, now),
                    }),
                  ),
                  Effect.ignore,
                ),
              ),
            ),
        ),
    ),
    tool(
      {
        name: "write_deal_brief",
        description:
          "Write or replace a deal's research brief, saved as the deal's memory (its Knowledge tab and what you recall about it later): a narrative of who is buying, what they need and why, plus why now, the buying group, competitors and tools they use today, risks, open questions and next steps. Only what sources and the CRM say; leave out what you don't know.",
        readOnly: false,
        input: Schema.Struct({
          deal_id: Schema.String.annotate({ description: "A deal id (del_…)." }),
          narrative: Schema.String.annotate({
            description: "Three to five sentences on the buyer, their need and the deal's state.",
          }),
          why_now: Text("What makes this deal timely: funding, hiring, a deadline, an incident."),
          needs: Lines("What the buyer needs from the workspace's product, one per line."),
          buying_group: Lines(
            "Who decides and who influences, one per line: name, role and their part in the deal.",
          ),
          competitors: Lines("Competitors in the deal and tools the buyer uses today."),
          risks: Lines("What could stall or lose the deal."),
          open_questions: Lines("What to find out next."),
          next_steps: Lines("Agreed or suggested next steps."),
          sources: Lines("The pages the brief came from, as URLs."),
        }),
      },
      Effect.fnUntraced(function* (input) {
        const now = yield* DateTime.nowAsDate;

        const result = yield* memory.research(caller, {
          dealId: input.deal_id,
          content: dealResearch(input, now),
        });

        return result.ok
          ? answer({ saved: true, note: "Facts appear in memory a few seconds after saving." })
          : refuse(result.message);
      }),
    ),
    tool(
      {
        name: "log_email",
        description:
          "Use comp__sync_google_mail for Google Mail. Log a thread from another connected mail app on a contact, company or deal. One activity per thread: logging the same `thread_id` again updates it. `summary` keeps the member's and the other side's own words (a quote or a close paraphrase of what was asked or agreed); never invent or embellish.",
        readOnly: false,
        input: Schema.Struct({
          thread_id: Schema.String.annotate({ description: "The mail app's thread id." }),
          subject: Schema.String,
          summary: Text("What the thread says, in its own words."),
          occurred_at: Schema.String.annotate({ description: "ISO time of the latest message." }),
          messages: Count("How many messages the thread has."),
          last_reply_at: Text("ISO time of the contact's latest reply, if they replied."),
          ...Links,
          external_url: Text("A link that opens the thread in the mail app."),
        }),
      },
      (input) => {
        if (
          input.external_url &&
          URL.canParse(input.external_url) &&
          new URL(input.external_url).hostname === "mail.google.com"
        ) {
          return Effect.succeed(
            refuse("Use comp__sync_google_mail to log Google Mail conversations."),
          );
        }

        return run(
          intel.logEmail(actor, {
            threadId: input.thread_id,
            subject: input.subject,
            summary: input.summary,
            occurredAt: input.occurred_at,
            messages: input.messages,
            lastReplyAt: input.last_reply_at,
            externalUrl: input.external_url,
            ...links(input),
          }),
        );
      },
    ),
    tool(
      {
        name: "log_meeting",
        description:
          "Log a calendar event from the member's connected calendar on a contact, company or deal; future events show as the next meeting. One activity per event: logging the same `event_id` again updates it. `summary` keeps the event's own words (its description or the notes); never invent what was said.",
        readOnly: false,
        input: Schema.Struct({
          event_id: Schema.String.annotate({ description: "The calendar's event id." }),
          subject: Schema.String.annotate({ description: "The event title." }),
          summary: Text("The event's description or notes, in their own words."),
          occurred_at: Schema.String.annotate({ description: "ISO start time." }),
          duration_minutes: Count("How long it is."),
          attendees: Count("How many people are invited."),
          ...Links,
          external_url: Text("A link that opens the event in the calendar."),
        }),
      },
      (input) =>
        run(
          intel.logMeeting(actor, {
            eventId: input.event_id,
            subject: input.subject,
            summary: input.summary,
            occurredAt: input.occurred_at,
            durationMinutes: input.duration_minutes,
            attendees: input.attendees,
            externalUrl: input.external_url,
            ...links(input),
          }),
        ),
    ),
  ];
}
