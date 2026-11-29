import { Schema } from "effect";
import type { EveMessagePart } from "eve/client";

const file = Schema.Struct({
  path: Schema.String,
  title: Schema.String,
  data: Schema.String,
  preview: Schema.optional(Schema.String),
});

const isFile = Schema.is(file);

export type Artifact = typeof file.Type & { id: string };

export function publishedArtifact(part: EveMessagePart): Artifact | null {
  if (
    part.type !== "tool" ||
    part.name !== "publish_artifact" ||
    part.state !== "completed" ||
    !isFile(part.output)
  )
    return null;

  return { id: part.callId, ...part.output };
}
