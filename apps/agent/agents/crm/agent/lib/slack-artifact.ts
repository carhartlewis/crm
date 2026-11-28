import type { ToolContext } from "eve/tools";
import { basename } from "node:path";
import { WebClient } from "@slack/web-api";
import { z } from "zod";
import { slackBotToken } from "./slack-installation.ts";

const destination = z.object({
  channel: z.string().regex(/^D[A-Z0-9]+$/),
  thread: z.string().regex(/^\d+\.\d+$/),
  team: z.string().regex(/^T[A-Z0-9]+$/),
});

type ArtifactFile = { path: string; bytes: Buffer };

async function upload(
  target: z.infer<typeof destination>,
  files: { filename: string; title: string; file: Buffer }[],
) {
  const slack = new WebClient(await slackBotToken(target.team));
  await slack.filesUploadV2({
    channel_id: target.channel,
    thread_ts: target.thread,
    file_uploads: files,
  });
}

export async function deliverSlackArtifact(
  metadata: ToolContext["channel"]["metadata"],
  artifact: ArtifactFile & { title: string },
  preview?: ArtifactFile,
  send = upload,
) {
  const target = destination.parse({
    channel: metadata.channelId,
    thread: metadata.threadTs,
    team: metadata.installationTeamId ?? metadata.teamId,
  });

  const files = [
    { title: artifact.title, filename: basename(artifact.path), file: artifact.bytes },
  ];

  if (preview)
    files.push({
      title: artifact.title + " (PDF)",
      filename: basename(preview.path),
      file: preview.bytes,
    });
  await send(target, files);
}
