/** Memory rules shared by the API and the web app: note input (ADR 0014) and the graph (ADR 0037). */

export * from "./graph.ts";

export * from "./source-id.ts";

export const MAX_NOTE_CHARACTERS = 4_000;

/** Why a member's note can't be saved, or undefined when it can. */
export function memoryNoteError(text: string) {
  const note = text.trim();

  if (!note) return "Write a note first";

  if (note.length > MAX_NOTE_CHARACTERS) {
    return `Keep a note under ${MAX_NOTE_CHARACTERS.toLocaleString("en")} characters`;
  }

  return undefined;
}
