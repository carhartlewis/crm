import { describe, expect, test } from "bun:test";
import {
  GMAIL_READONLY_SCOPE,
  GMAIL_SEND_SCOPE,
  GOOGLE_CALENDAR_READ_SCOPE,
  googleConnectionState,
  gmailAccess,
  mailNudge,
  mailState,
  parseScopes,
} from "@comp/core/email";

describe("parseScopes", () => {
  test("reads better-auth's commas and Google's spaces, without duplicates", () => {
    expect(parseScopes("openid,email, profile")).toEqual(["openid", "email", "profile"]);
    expect(parseScopes(`openid ${GMAIL_SEND_SCOPE}  ${GMAIL_SEND_SCOPE}`)).toEqual([
      "openid",
      GMAIL_SEND_SCOPE,
    ]);
    expect(parseScopes(null)).toEqual([]);
    expect(parseScopes("")).toEqual([]);
  });
});

describe("gmailAccess", () => {
  test("names what the grant allows", () => {
    expect(gmailAccess([GMAIL_SEND_SCOPE, GMAIL_READONLY_SCOPE])).toBe("send_and_read");
    expect(gmailAccess(["openid", GMAIL_SEND_SCOPE])).toBe("send");
    expect(gmailAccess([GMAIL_READONLY_SCOPE])).toBe("read");
    expect(gmailAccess(["openid", "email", "profile"])).toBe("none");
  });

  test("counts wider Gmail scopes", () => {
    expect(gmailAccess(["https://mail.google.com/"])).toBe("send_and_read");
    expect(gmailAccess(["https://www.googleapis.com/auth/gmail.modify"])).toBe("send_and_read");
    expect(gmailAccess(["https://www.googleapis.com/auth/gmail.compose"])).toBe("send");
  });
});

describe("mailState", () => {
  const both = [GMAIL_SEND_SCOPE, GMAIL_READONLY_SCOPE];

  test("is not granted without a mailbox or a send scope", () => {
    expect(mailState({ status: "disconnected", grantedScopes: both })).toBe("disconnected");
    expect(mailState(null)).toBe("not_granted");
    expect(mailState({ status: "active", grantedScopes: ["openid", "email"] })).toBe("not_granted");
    expect(mailState({ status: "active", grantedScopes: [GMAIL_READONLY_SCOPE] })).toBe(
      "read_only",
    );
  });

  test("is connected with send, also when granular consent dropped read", () => {
    expect(mailState({ status: "active", grantedScopes: both })).toBe("connected");
    expect(mailState({ status: "active", grantedScopes: [GMAIL_SEND_SCOPE] })).toBe("connected");
  });

  test("needs a reconnect before anything else", () => {
    expect(mailState({ status: "needs_reconnect", grantedScopes: both })).toBe("needs_reconnect");
    expect(mailState({ status: "needs_reconnect", grantedScopes: [] })).toBe("needs_reconnect");
  });

  test("keeps a paused mailbox paused", () => {
    expect(mailState({ status: "paused", grantedScopes: both })).toBe("paused");
  });
});

describe("mailNudge", () => {
  test("asks to connect or reconnect, and is quiet otherwise", () => {
    expect(mailNudge("not_granted")).toBe("connect");
    expect(mailNudge("needs_reconnect")).toBe("reconnect");
    expect(mailNudge("connected")).toBeNull();
    expect(mailNudge("paused")).toBeNull();
  });
});

const grant = (...grantedScopes: string[]) => ({ status: "active" as const, grantedScopes });

test("the sidebar identifies missing Google read permissions on a connected mailbox", () => {
  const mail = grant(GMAIL_SEND_SCOPE, GMAIL_READONLY_SCOPE);
  expect(googleConnectionState([mail]).missingGoogleAccess).toBe("calendar");
  expect(googleConnectionState([grant(GMAIL_SEND_SCOPE)]).missingGoogleAccess).toBe(
    "mail_and_calendar",
  );
  expect(
    googleConnectionState([grant(GMAIL_SEND_SCOPE, GOOGLE_CALENDAR_READ_SCOPE)])
      .missingGoogleAccess,
  ).toBe("mail");
  expect(
    googleConnectionState([mail, grant(GOOGLE_CALENDAR_READ_SCOPE)]).missingGoogleAccess,
  ).toBeNull();
});
