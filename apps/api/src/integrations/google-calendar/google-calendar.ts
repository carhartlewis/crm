import { GOOGLE_CALENDAR_READ_SCOPE } from "@comp/core/email";
import { Effect, Option, Schema } from "effect";
import type { Pool } from "pg";
import type { AuthService } from "../../domains/auth/auth.ts";
import type { AgentCaller } from "../../domains/memory/memory.ts";
import { type AgentTool, answer, refuse, tool } from "../../domains/comp-tools/agent-tool.ts";
import { storeCall } from "../../platform/failures.ts";

const timestamp = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/),
);

const date = Schema.Struct({
  date: Schema.optional(Schema.String),
  dateTime: Schema.optional(Schema.String),
  timeZone: Schema.optional(Schema.String),
});

const person = Schema.Struct({
  email: Schema.optional(Schema.String),
  displayName: Schema.optional(Schema.String),
  self: Schema.optional(Schema.Boolean),
  resource: Schema.optional(Schema.Boolean),
  responseStatus: Schema.optional(Schema.String),
});

const page = Schema.Struct({
  nextPageToken: Schema.optional(Schema.String),
  timeZone: Schema.optional(Schema.String),
  items: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      summary: Schema.optional(Schema.String),
      start: date,
      end: date,
      htmlLink: Schema.optional(Schema.String),
      organizer: Schema.optional(person),
      attendees: Schema.optional(Schema.Array(person)),
      attendeesOmitted: Schema.optional(Schema.Boolean),
    }),
  ),
});

const reasonList = Schema.optional(
  Schema.Array(Schema.Struct({ reason: Schema.optional(Schema.String) })),
);

const decodeFailure = Schema.decodeUnknownOption(
  Schema.Struct({
    error: Schema.Struct({ details: reasonList, errors: reasonList }),
  }),
);

export async function calendarFailure(response: Response) {
  const fallback = `Google Calendar returned HTTP ${response.status}. The event list could not be read.`;

  if (response.status !== 403) return fallback;
  const failure = decodeFailure(await response.json().catch(() => null));

  if (Option.isNone(failure)) return fallback;
  const { details = [], errors = [] } = failure.value.error;
  const reasons = new Set([...details, ...errors].map((item) => item.reason));

  if (reasons.has("SERVICE_DISABLED") || reasons.has("accessNotConfigured"))
    return "The Google Calendar API is disabled for the app's Google Cloud project. Ask the project administrator to enable the Google Calendar API, then retry.";

  if (reasons.has("ACCESS_TOKEN_SCOPE_INSUFFICIENT") || reasons.has("insufficientPermissions"))
    return "Google reports that the access token lacks Calendar read permission. Choose Update Google permissions on the Google Mail card in Connections.";

  if (reasons.has("userRateLimitExceeded") || reasons.has("rateLimitExceeded"))
    return "Google Calendar's rate limit was reached. Try again later.";

  return fallback;
}

const decodePage = Schema.decodeUnknownEffect(page);

/** `comp__list_calendar_events`: the member's primary Google Calendar, read with their token. */
export function calendarTool(
  db: Pick<Pool, "query">,
  caller: AgentCaller,
  tokens: AuthService["googleTokens"],
  fetchEvents: (url: URL, init: RequestInit) => Promise<Response> = fetch,
): AgentTool {
  return tool(
    {
      name: "list_calendar_events",
      description:
        "Read events from the member's primary Google Calendar between two RFC3339 timestamps with UTC offsets. Returns meeting titles, times, organizers and attendees. Pass nextPageToken as pageToken to continue.",
      readOnly: true,
      input: Schema.Struct({
        start: timestamp,
        end: timestamp,
        pageToken: Schema.optional(Schema.String),
      }),
    },
    Effect.fnUntraced(function* ({ start, end, pageToken }) {
      if (!(Date.parse(start) < Date.parse(end)))
        return refuse("Choose a valid date range with the end after the start.");

      const {
        rows: [box],
      } = yield* storeCall("calendar.mailbox", () =>
        db.query<{ account_id: string }>(
          `SELECT b.account_id FROM mailbox b JOIN member m ON m."userId"=b.user_id AND m."organizationId"=$1
      WHERE b.user_id=$2 AND b.status IN ('active','paused') AND $3=ANY(b.granted_scopes) ORDER BY b.updated_at DESC,b.id LIMIT 1`,
          [caller.workspaceId, caller.userId, GOOGLE_CALENDAR_READ_SCOPE],
        ),
      );

      if (!box)
        return refuse(
          "Google Calendar read access is missing. Open Connections → Google Mail and connect or update Google permissions.",
        );
      const url = new URL("https://www.googleapis.com/calendar/v3/calendars/primary/events");
      url.search = new URLSearchParams({
        timeMin: start,
        timeMax: end,
        singleEvents: "true",
        orderBy: "startTime",
        maxResults: "100",
        fields:
          "timeZone,nextPageToken,items(id,summary,start,end,htmlLink,organizer(email,displayName,self),attendees(email,displayName,self,resource,responseStatus),attendeesOmitted)",
      }).toString();

      if (pageToken) url.searchParams.set("pageToken", pageToken);

      const { accessToken } = yield* tokens(caller.userId, box.account_id).pipe(Effect.orDie);

      const response = yield* storeCall("calendar.events", () =>
        fetchEvents(url, { headers: { Authorization: `Bearer ${accessToken}` } }),
      );

      // Cannot reject: `calendarFailure` reads the body with `.catch(() => null)`.
      if (!response.ok) return refuse(yield* Effect.promise(() => calendarFailure(response)));

      const events = yield* storeCall("calendar.read", () => response.json());

      return answer(yield* decodePage(events).pipe(Effect.orDie));
    }),
  );
}
