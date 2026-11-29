import type { EveMessage } from "eve/client";
import { createContext } from "react";

export interface ArtifactReference {
  title: string;
  path: string;
  revision: string;
  page: number;
  quote: string;
}

export const ArtifactContext = createContext<{
  active: ArtifactReference | null;
  attached: ArtifactReference | null;
  clear: () => void;
} | null>(null);

export function withArtifact(message: string, reference: ArtifactReference | null) {
  if (!reference) return message;
  const { path, revision, page, quote } = reference;

  return `${message}\n\nArtifact: ${JSON.stringify(path)} (revision ${revision}, page ${page})${quote ? `\nSelected text: ${JSON.stringify(quote)}` : ""}`;
}

// Older transcripts store the agent's edit context as a suffix on the member's text.
const artifactSuffix =
  /\n\nArtifact: "(?:[^"\\\r\n]|\\.)*" \(revision [^\r\n]+, page \d+\)(?:\nSelected text: "(?:[^"\\\r\n]|\\.)*")?$/;

export function displayMessage(message: EveMessage): EveMessage {
  if (message.role !== "user") return message;

  return {
    ...message,
    parts: message.parts.map((part) =>
      part.type === "text" ? { ...part, text: part.text.replace(artifactSuffix, "") } : part,
    ),
  };
}
