import { connect, createServer, type Socket } from "node:net";
import { resolveRelayTarget } from "@comp/core/browser-relay/target";

/**
 * The chat browser's network guard (ADR 0049): a loopback SOCKS5 proxy its webviews must use.
 * Every destination is resolved here and refused unless it's a public address, then dialled at
 * the address that was checked, so a page can't reach the person's machine, their office network
 * or a metadata address, and DNS rebinding can't swap the address afterwards. The same rule the
 * relay applies to the sandbox browser.
 */
export async function startNetworkGuard(
  resolve = resolveRelayTarget,
  dial: (options: { host: string; port: number; family: number }) => Socket = (options) =>
    connect({ ...options, allowHalfOpen: true }),
) {
  const open = new Set<Socket>();

  const server = createServer({ allowHalfOpen: true }, (client) => {
    open.add(client);
    client.once("close", () => open.delete(client));
    client.on("error", () => client.destroy());
    client.setTimeout(10000, () => client.destroy());
    let buffered = Buffer.alloc(0);
    let greeted = false;

    const refuse = (code: number) => {
      client.end(Buffer.from([5, code, 0, 1, 0, 0, 0, 0, 0, 0]));
    };

    async function connectTo(host: string, port: number) {
      let upstream: Socket;

      try {
        const address = await resolve(host);
        upstream = dial({ host: address.address, port, family: address.family });
      } catch {
        // "Connection not allowed by ruleset".
        refuse(2);

        return;
      }

      upstream.on("error", () => {
        if (!client.destroyed) refuse(5);
      });
      open.add(upstream);
      upstream.once("close", () => open.delete(upstream));
      upstream.once("connect", () => {
        client.setTimeout(0);
        client.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
        client.pipe(upstream);
        upstream.pipe(client);
      });
      client.once("close", () => upstream.destroy());
      upstream.once("close", () => client.destroy());
    }

    const onData = (data: Buffer) => {
      buffered = Buffer.concat([buffered, data]);

      if (buffered.length > 1024) {
        client.destroy();

        return;
      }

      if (!greeted) {
        if (buffered.length < 2 || buffered.length < 2 + (buffered[1] ?? 0)) return;

        // SOCKS5, no authentication.
        if (buffered[0] !== 5 || !buffered.subarray(2, 2 + (buffered[1] ?? 0)).includes(0)) {
          client.destroy();

          return;
        }

        buffered = buffered.subarray(2 + (buffered[1] ?? 0));
        client.write(Buffer.from([5, 0]));
        greeted = true;
      }

      if (buffered.length < 5) return;

      // CONNECT only.
      if (buffered[0] !== 5 || buffered[1] !== 1 || buffered[2] !== 0) {
        refuse(7);

        return;
      }

      const kind = buffered[3];
      const length = kind === 3 ? (buffered[4] ?? 0) : kind === 1 ? 4 : kind === 4 ? 16 : 0;
      const offset = kind === 3 ? 5 : 4;

      if (!length) {
        refuse(8);

        return;
      }

      if (buffered.length < offset + length + 2) return;

      const bytes = buffered.subarray(offset, offset + length);

      const host =
        kind === 3
          ? bytes.toString("utf8")
          : kind === 1
            ? [...bytes].join(".")
            : Array.from({ length: 8 }, (_, index) =>
                bytes.readUInt16BE(index * 2).toString(16),
              ).join(":");

      const port = buffered.readUInt16BE(offset + length);
      client.off("data", onData);

      if (port === 0) {
        refuse(2);

        return;
      }

      void connectTo(host, port);
    };

    client.on("data", onData);
  });

  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => done());
  });

  const address = server.address();

  if (!address || !(address instanceof Object)) throw new Error("The network guard didn't start");

  return {
    port: address.port,
    close: () =>
      new Promise<void>((done) => {
        server.close(() => done());

        for (const socket of open) socket.destroy();
      }),
  };
}
