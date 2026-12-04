import { defineAgent } from "eve";

export default defineAgent({
  // Through the Vercel AI Gateway (`AI_GATEWAY_API_KEY`), with a zero-retention provider. Sonnet
  // explores a system for evidence and works out where proof lives, where Haiku stopped after
  // the first page; it reads images and PDFs (ADR 0060, superseding 0052's model).
  model: "anthropic/claude-sonnet-5.5",
  // Medium effort: evidence work plans where each item's proof lives before it wraps up.
  reasoning: "medium",
  // Chats stay in the sidebar (ADR 0018): no idle end, and eve keeps private transcripts
  // instead of requesting their deletion outside development.
  limits: { sessionTimeoutMs: false },
  experimental: { workflow: { retention: "default" } },
});
