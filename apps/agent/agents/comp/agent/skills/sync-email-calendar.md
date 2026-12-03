---
description: Use when asked to sync, log or catch up on email and calendar history with a Comp AI contact, company or deal, to review recent meetings for potential Comp AI contacts, or to sync email and calendar for a record.
---

# Sync email and calendar into Comp AI

Log the member's real email threads and calendar events with Comp AI contacts as activity, so the
record's Activity tab and "We know them" show them. Work only from the member's connected apps on
the `connections` connection: a mail app (such as Superhuman or a custom mail connector) and
a connected calendar or meeting app such as Granola.

Load the `comp-tools` skill first if you haven't in this chat: it has each tool's exact
parameter names.

Google Mail sync runs as a system workflow. For a manual refresh use
`connections__comp__sync_google_mail`. Search logged messages with `connections__comp__search_email`
and read a thread with `connections__comp__get_email_thread`. Use the third-party mail steps below
only for other mail apps. When a workflow asks for calendar alone, use only the calendar steps.

## Review meetings for potential contacts

When asked who to add from a date range, start with the meetings. Call `connections__comp__list_calendar_events` for the requested range in the member’s timezone. Follow every nextPageToken. For other sources use `eve__search` to discover
connected tools for listing calendar events and searching meetings or Granola notes by date.
Inspect the returned signatures and invoke a matching read tool through `eve__tool`. Follow
pagination for the requested period. A meeting-notes source covers only recorded meetings, so
name that source in the answer.

Compare external attendees against Comp AI contacts by email. Recommend missing people with the
meeting that supports each suggestion. Flag ambiguous names. A request for recommendations
ends with the shortlist. Create contacts only when the member asks.

If discovery returns no matching tool, say which source you looked for. If a read fails, report
the error it returned. An empty result means the source returned no meetings for that period.
Only claim a calendar search after calling a calendar read tool. Google Mail and Calendar share one connection. Suggest Update Google permissions only when the tool reports missing Calendar read access. If the API is disabled, direct the Google Cloud project administrator to enable the Google Calendar API.

## Sync activity for known records

1. Find the people. For a company, list its contacts (`connections__comp__list_contacts` with its
   `companyId`); for a deal, read it and list its company's contacts; for a contact, read them.
   Keep each contact's id and email. A contact without an email can't be matched: skip them.
2. Search mail for each email address (from or to), newest first, about the last 90 days unless
   the person asked for another range. Read each thread you log.
3. Search the calendar for events with each address as an attendee: the last 90 days and the next
   30 days, so the next meeting shows too.
4. Log each thread once with `connections__comp__log_email` and each event once with
   `connections__comp__log_meeting`: the app's own thread or event id, the subject, the time of
   the latest message (or the event start), the message count or duration and attendee count, a
   link that opens it, and the contact id (plus the deal id when the thread is clearly about that
   deal). Logging the same id again updates it, so re-running is safe.
5. Reply with one line per kind: how many threads and meetings you logged, and the next meeting
   if there is one. No table of the threads.

## Rules

- `summary` keeps the thread's or event's own words: quote or closely paraphrase what was asked,
  offered or agreed, in a sentence or two. Never invent or embellish, and never add what you
  think it means.
- Skip newsletters, automated notifications, calendar holds without other attendees, and anything
  that isn't a conversation with the contact.
- Never put mailbox or calendar text into a web search query, and never copy it into the sandbox
  or a file. Read it through the apps' tools and write only the summary to Comp AI.
- These are writes: the chat's permission mode decides whether the member approves them first.
