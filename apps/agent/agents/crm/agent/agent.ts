import { defineAgent } from "eve";

export default defineAgent({
  // Through the Vercel AI Gateway (`AI_GATEWAY_API_KEY`), with a zero-retention provider. Haiku
  // drives the browser in fewer, surer steps than GLM 5.3 Fast did, and reads images and PDFs
  // (ADR 0052).
  model: "anthropic/claude-haiku-5.5",
  // Low effort keeps each step quick; tool loops like the browser's need little thinking.
  reasoning: "low",
  // Chats stay in the sidebar (ADR 0018): no idle end, and eve keeps private transcripts
  // instead of requesting their deletion outside development.
  limits: { sessionTimeoutMs: false },
  experimental: { workflow: { retention: "default" } },
});
