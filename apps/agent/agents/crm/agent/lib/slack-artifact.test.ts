import { expect, test } from "bun:test";
import { deliverSlackArtifact } from "./slack-artifact.ts";

const metadata = { channelId: "D123", threadTs: "1795903603.014059", installationTeamId: "T123" };

const file = {
  title: "Quarterly review",
  path: "/workspace/review.html",
  bytes: Buffer.from("<p>Review</p>"),
};

const pdf = { path: "/workspace/review.pdf", bytes: Buffer.from("%PDF-1.7") };

test("delivers the original and its PDF together to the originating private thread", async () => {
  expect.assertions(2);
  await deliverSlackArtifact(metadata, file, pdf, async (target, files) => {
    expect(target).toEqual({ channel: "D123", thread: metadata.threadTs, team: "T123" });
    expect(files).toEqual([
      { title: file.title, filename: "review.html", file: file.bytes },
      { title: "Quarterly review (PDF)", filename: "review.pdf", file: pdf.bytes },
    ]);
  });
});

test("a failed attachment fails publication", async () => {
  await expect(
    deliverSlackArtifact(metadata, file, undefined, async () => {
      throw new Error("missing_scope");
    }),
  ).rejects.toThrow("missing_scope");
});
