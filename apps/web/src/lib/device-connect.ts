/**
 * The device agent's browser handoff (spec 9.6): the agent opens
 * `/device-connect?challenge&state&port&name`, the page asks the API for a one-time enrolment
 * code bound to the challenge and hands it to the agent's loopback callback. Pure and free of
 * imports, because the route reads its search in cold entry.
 */

/** An S256 PKCE challenge: 43 base64url characters, as the API takes it. */
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;

export const isChallenge = (value: string) => CHALLENGE.test(value);

/** The agent listens on an ephemeral port, never a privileged one. */
const PORT_MIN = 1024;
const PORT_MAX = 65_535;

const STATE = /^[A-Za-z0-9_-]{8,200}$/;

/** The longest device name the page shows. */
const NAME_MAX = 64;

/**
 * Control characters, bidi marks, overrides and isolates, zero-width and line-separator
 * characters: the name comes from the link, so none of them may disguise it.
 */
const HIDDEN = /[\p{Cc}\u061C\u200B-\u200F\u2028-\u202E\u2060\u2066-\u2069\uFEFF]/gu;

/** A device name from a link as the page shows it: visible characters only, capped. */
export function cleanDeviceName(name: string) {
  return Array.from(name.replace(HIDDEN, "").trim()).slice(0, NAME_MAX).join("").trim();
}

/** What the agent puts on the link it opens: `/device-connect?challenge&state&port&name`. */
export interface ConnectSearch {
  readonly challenge?: string;
  readonly state?: string;
  readonly port?: string;
  readonly name?: string;
}

export interface ConnectParams {
  /** The PKCE challenge; the verifier stays in the agent. */
  readonly challenge: string;
  /** The agent's one-time state; its callback accepts only this one. */
  readonly state: string;
  /** The agent's loopback port. */
  readonly port: number;
  /** The device's name, as the person sees it. */
  readonly name: string;
}

export type ConnectParamsResult =
  | { readonly ok: true; readonly params: ConnectParams }
  | { readonly ok: false; readonly reason: "missing" | "invalid" };

/** A search value after the router's JSON parsing. */
type SearchValue = string | number | boolean | null;

/** The link's values before they are read: a number-like port arrives as a number. */
export interface ConnectSearchInput {
  readonly challenge?: SearchValue;
  readonly state?: SearchValue;
  readonly port?: SearchValue;
  readonly name?: SearchValue;
}

/** A search value as text, or undefined. */
const searchText = (value: SearchValue | undefined) =>
  value === undefined || value === null ? undefined : String(value);

/** The link's values as strings, for the route's `validateSearch`; nothing else passes. */
export function connectSearch(search: ConnectSearchInput): ConnectSearch {
  return {
    challenge: searchText(search.challenge),
    state: searchText(search.state),
    port: searchText(search.port),
    name: searchText(search.name),
  };
}

/** Reads and checks the agent's handoff; a bad link never reaches the API. */
export function parseConnectParams(search: ConnectSearch): ConnectParamsResult {
  const challenge = search.challenge?.trim();
  const state = search.state?.trim();
  const port = search.port?.trim();
  const name = cleanDeviceName(search.name ?? "");

  if (!challenge || !state || !port || !name) return { ok: false, reason: "missing" };

  const number = /^\d{1,5}$/.test(port) ? Number(port) : Number.NaN;

  if (
    !(number >= PORT_MIN && number <= PORT_MAX) ||
    !CHALLENGE.test(challenge) ||
    !STATE.test(state)
  ) {
    return { ok: false, reason: "invalid" };
  }

  return { ok: true, params: { challenge, state, port: number, name } };
}

/**
 * The agent's loopback callback, built from the checked port only, so the code can only go to
 * this computer's agent.
 */
export function connectCallbackUrl(args: { port: number; code: string; state: string }) {
  const url = new URL(`http://127.0.0.1:${args.port}/callback`);

  url.searchParams.set("code", args.code);
  url.searchParams.set("state", args.state);

  return url.href;
}
