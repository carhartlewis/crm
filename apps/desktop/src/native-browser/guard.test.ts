import { expect, test } from "bun:test";
import { connect, createServer } from "node:net";
import { once } from "node:events";
import { startNetworkGuard } from "./guard.ts";

/** A SOCKS5 CONNECT to `host`:`port` through the guard; the reply code and the open socket. */
async function socks(guardPort: number, host: string, port: number) {
  const socket = connect({ host: "127.0.0.1", port: guardPort });
  await once(socket, "connect");
  let buffered = Buffer.alloc(0);
  const ended = once(socket, "end");

  socket.on("data", (data: Buffer) => {
    buffered = Buffer.concat([buffered, data]);
  });

  socket.write(Buffer.from([5, 1, 0]));

  const name = Buffer.from(host);
  socket.write(
    Buffer.concat([
      Buffer.from([5, 1, 0, 3, name.length]),
      name,
      Buffer.from([port >> 8, port & 255]),
    ]),
  );

  // oxlint-disable-next-line no-await-in-loop -- waits for the two replies
  for (let tries = 0; tries < 100 && buffered.length < 12; tries++) await Bun.sleep(5);

  return { code: buffered[3], socket, ended, rest: () => buffered.subarray(12) };
}

test("a public site is reached at the address the guard checked", async () => {
  const site = createServer((socket) => socket.end("hello"));
  site.listen(0, "127.0.0.1");
  await once(site, "listening");
  const siteAddress = site.address();

  if (!siteAddress || !(siteAddress instanceof Object)) throw new Error("Missing fixture port");

  const sitePort = siteAddress.port;
  const dialled: string[] = [];

  const guard = await startNetworkGuard(
    async () => ({ address: "93.184.216.34", family: 4 }),
    (options) => {
      dialled.push(`${options.host}:${options.port}`);

      return connect({ host: "127.0.0.1", port: sitePort });
    },
  );

  try {
    const { code, ended, rest } = await socks(guard.port, "example.com", 443);
    await ended;
    expect(code).toBe(0);
    expect(rest().toString()).toBe("hello");
    expect(dialled).toEqual(["93.184.216.34:443"]);
  } finally {
    await guard.close();
    site.close();
  }
});

test("a private, local or metadata destination is refused and never dialled", async () => {
  let dials = 0;

  const guard = await startNetworkGuard(undefined, () => {
    dials++;
    throw new Error("Must not dial");
  });

  try {
    for (const host of ["localhost", "127.0.0.1", "169.254.169.254", "10.0.0.1"]) {
      // oxlint-disable-next-line no-await-in-loop -- one destination at a time
      const { code, socket } = await socks(guard.port, host, 80);
      socket.destroy();
      expect(code).toBe(2);
    }

    expect(dials).toBe(0);
  } finally {
    await guard.close();
  }
});
