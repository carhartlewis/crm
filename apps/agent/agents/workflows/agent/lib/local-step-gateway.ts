import type { SandboxRunOptions, SandboxSession } from "eve/sandbox";

/** Loopback in a remote sandbox is private to that VM. In dev the agent forwards SDK
 * request bodies over the command's stdio to the same authenticated step gateway. */
export function needsLocalGateway(apiUrl: string) {
  return ["localhost", "127.0.0.1", "[::1]"].includes(new URL(apiUrl).hostname);
}

export async function runWithLocalGateway(
  sandbox: Pick<SandboxSession, "spawn">,
  command: SandboxRunOptions,
  input: { apiUrl: string; token: string; preview: boolean },
) {
  const child = await sandbox.spawn({
    ...command,
    env: { COMP_STEP_STDIO: "1" },
    stdin: true,
  });

  const writer = child.stdin?.getWriter();

  if (!writer) throw new Error("The sandbox did not open the step gateway stream.");

  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const endpoint = new URL("/api/agent/workflows/step-tool", input.apiUrl);

  let pending = "";

  const forward = async (body: string) => {
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        redirect: "error",
        headers: {
          authorization: `Bearer ${input.token}`,
          "content-type": "application/json",
          ...(input.preview && { "x-comp-preview": "1" }),
        },
        body,
        signal: AbortSignal.timeout(30_000),
      });

      return [response.status, await response.text()];
    } catch {
      return [
        503,
        JSON.stringify({
          ok: false,
          code: "unavailable",
          error: "The local Comp AI did not answer.",
        }),
      ];
    }
  };

  try {
    const requests = child.stdout.pipeTo(
      new WritableStream({
        async write(chunk) {
          pending += decoder.decode(chunk, { stream: true });

          if (pending.length > 4 * 1024 * 1024) throw new Error("Step gateway request too large.");

          const newline = pending.indexOf("\n");

          if (newline === -1) return;

          // One outstanding call per stream. A step cannot queue extra writes behind it.
          if (newline !== pending.length - 1) throw new Error("Invalid step gateway frame.");

          const reply = await forward(pending.slice(0, newline));

          pending = "";
          await writer.write(encoder.encode(JSON.stringify(reply) + "\n"));
        },
      }),
    );

    const [result] = await Promise.all([
      child.wait(),
      requests,
      child.stderr.pipeTo(new WritableStream()),
    ]);

    return { ...result, stdout: "", stderr: "" };
  } finally {
    await Promise.resolve(child.kill()).catch(() => undefined);
    writer.releaseLock();
  }
}
