// Ported from comp-neo (packages/ui/src/lib/partial-json.ts), without zod.
// Reads JSON that has only partly arrived, such as a tool call's input while
// the model is still writing it. Ported from the Atlas harness
// (packages/core/src/json/partial.ts). A string value grows as its characters
// arrive; a key with no value yet, an escape still mid-flight, a number that
// cannot end where the stream stopped and a half-spelled literal are held
// back until they can be read. Every container the stream left open is closed.

/** A JSON value: what a whole or repaired document parses to. */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

type Frame = { closer: "}" | "]"; safeEnd: number };

type Scan = "value" | "key" | "colon" | "delimiter" | "text" | "number" | "literal";

const WHITESPACE = new Set([" ", "\n", "\r", "\t"]);

const UNENDABLE_NUMBER_TAIL = new Set([".", "e", "E", "+", "-"]);

const LITERALS = new Set(["true", "false", "null"]);

const HEX_QUAD = /^[0-9a-fA-F]{4}$/;

const isDigit = (char: string) => char >= "0" && char <= "9";

const startsNumber = (char: string) => char === "-" || isDigit(char);

const endsToken = (char: string) =>
  char === "," || char === "}" || char === "]" || WHITESPACE.has(char);

/** Where the readable part of a string that opened at `quoteAt` ends. */
function readableTextEnd(text: string, quoteAt: number): number {
  let cursor = quoteAt + 1;
  let readable = cursor;

  while (cursor < text.length) {
    if (text.charAt(cursor) !== "\\") {
      cursor += 1;
      readable = cursor;
      continue;
    }

    const escaped = text.charAt(cursor + 1);

    if (escaped === "") return readable;

    if (escaped !== "u") {
      cursor += 2;
      readable = cursor;
      continue;
    }

    if (!HEX_QUAD.test(text.slice(cursor + 2, cursor + 6))) return readable;

    cursor += 6;
    readable = cursor;
  }

  return readable;
}

function endableNumberEnd(text: string, from: number): number {
  let end = text.length;

  while (end > from && UNENDABLE_NUMBER_TAIL.has(text.charAt(end - 1))) end -= 1;

  return end;
}

/** The text cut back to what can be read, with its open containers closed. */
function completable(text: string): string {
  const stack: Frame[] = [];
  let state: Scan = "value";
  let tokenAt = 0;
  let readingKey = false;
  let escaped = false;

  const innermostSafeEnd = () => stack.at(-1)?.safeEnd ?? 0;

  const completedAt = (end: number) => {
    const frame = stack.at(-1);

    if (frame !== undefined) frame.safeEnd = end;

    state = "delimiter";
  };

  for (let cursor = 0; cursor < text.length; cursor += 1) {
    const char = text.charAt(cursor);

    if (state === "text") {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') {
        if (readingKey) state = "colon";
        else completedAt(cursor + 1);
      }

      continue;
    }

    if (state === "number" || state === "literal") {
      if (!endsToken(char)) continue;

      completedAt(cursor);
    }

    if (WHITESPACE.has(char)) continue;

    if (char === "{" || char === "[") {
      stack.push({ closer: char === "{" ? "}" : "]", safeEnd: cursor + 1 });
      state = char === "{" ? "key" : "value";
      continue;
    }

    if (char === "}" || char === "]") {
      stack.pop();
      completedAt(cursor + 1);
      continue;
    }

    if (char === ",") {
      state = stack.at(-1)?.closer === "}" ? "key" : "value";
      continue;
    }

    if (char === ":") {
      state = "value";
      continue;
    }

    if (char === '"') {
      readingKey = state === "key";
      state = "text";
      tokenAt = cursor;
      continue;
    }

    tokenAt = cursor;
    state = startsNumber(char) ? "number" : "literal";
  }

  const closers: string[] = [];
  let cut = text.length;

  if (state === "text" && readingKey) cut = innermostSafeEnd();
  else if (state === "text") {
    cut = readableTextEnd(text, tokenAt);
    closers.push('"');
  } else if (state === "number") {
    const end = endableNumberEnd(text, tokenAt);

    cut = end > tokenAt ? end : innermostSafeEnd();
  } else if (state === "literal") {
    cut = LITERALS.has(text.slice(tokenAt)) ? text.length : innermostSafeEnd();
  } else if (state === "value" || state === "key" || state === "colon") {
    cut = innermostSafeEnd();
  }

  for (let depth = stack.length - 1; depth >= 0; depth -= 1) {
    const frame = stack[depth];

    if (frame) closers.push(frame.closer);
  }

  return text.slice(0, cut) + closers.join("");
}

function parsed(text: string): JsonValue | undefined {
  try {
    // SAFETY: JSON.parse only returns JSON values.
    return JSON.parse(text) as JsonValue;
  } catch {
    return undefined;
  }
}

/**
 * The value that has arrived so far, or undefined when nothing can be read
 * yet. Whole JSON parses as it is.
 */
export function readPartialJson(text: string): JsonValue | undefined {
  if (text.trim() === "") return undefined;

  const whole = parsed(text);

  if (whole !== undefined) return whole;

  const repaired = completable(text);

  return repaired.trim() === "" ? undefined : parsed(repaired);
}
