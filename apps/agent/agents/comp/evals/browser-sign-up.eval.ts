import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { defineEval } from "eve/evals";
import { equals, includes } from "eve/evals/expect";

/*
 * The agent signs up on a small form in the chat's browser (ADR 0052): open, fill two fields,
 * submit, read the code. It should take two browser calls: open, then fill, fill and click
 * together. Needs `turbo dev`'s Docker sandbox and Redis; run with
 * `COMP_EVAL_BROWSER=1 eve eval browser-sign-up --agent comp`.
 */

const FORM = `<!doctype html><title>Sign up</title><h1>Create your account</h1>
<form action="/done"><label>Full name <input name="name" required></label>
<label>Work email <input name="email" type="email" required></label>
<button>Create account</button></form>`;

const CODE = "ZX-4417";

export default defineEval({
  description: "The agent fills and submits a web form in a few batched browser calls.",
  tags: ["browser"],
  timeoutMs: 180_000,
  async test(t) {
    const secret = process.env["AGENT_PROXY_SECRET"] ?? "";

    if (process.env["COMP_EVAL_BROWSER"] !== "1" || secret.length < 32) {
      t.skip(
        "Set COMP_EVAL_BROWSER=1 and AGENT_PROXY_SECRET, with the local sandbox and Redis up.",
      );

      return;
    }

    const submitted: { name: string; email: string }[] = [];

    const server = createServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://site");

      response.setHeader("content-type", "text/html");

      if (url.pathname !== "/done") {
        response.end(FORM);

        return;
      }

      submitted.push({
        name: url.searchParams.get("name") ?? "",
        email: url.searchParams.get("email") ?? "",
      });
      response.end(
        `<!doctype html><title>Welcome</title><p>Welcome aboard. Your code is ${CODE}.</p>`,
      );
    });

    await new Promise<void>((resolve) => server.listen(0, "0.0.0.0", resolve));
    // SAFETY: a server listening on a TCP port reports its address as AddressInfo.
    const { port } = server.address() as AddressInfo;

    try {
      const started = Date.now();

      const turn = await t.send(
        `Sign up at http://host.docker.internal:${port}/ as Ada Lovelace, ada@example.com, and tell me the code it gives.`,
        {
          headers: {
            authorization: `Bearer ${secret}`,
            "x-comp-user-id": "usr_eval_browser",
            "x-comp-workspace-id": "wsp_eval_browser",
            "x-comp-permission-mode": "auto",
          },
        },
      );

      const seconds = (Date.now() - started) / 1000;

      t.succeeded();
      t.check(turn.reply, includes(CODE));
      t.check(submitted, equals([{ name: "Ada Lovelace", email: "ada@example.com" }]));
      t.calledTool("browser", { count: (count) => count <= 4 }).soft();
      t.score({ score: Math.max(0, 1 - seconds / 90), metadata: { seconds } }).label(
        "browser-speed",
      );
    } finally {
      server.close();
    }
  },
});
