import { isIP, BlockList } from "node:net";
import { lookup } from "node:dns/promises";

const blocked = new BlockList();

for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const)
  blocked.addSubnet(address, prefix, "ipv4");

// Relay only global unicast IPv6; exclude transition/tunnel and documentation ranges.
for (const [address, prefix] of [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
] as const)
  blocked.addSubnet(address, prefix, "ipv6");

export function publicRelayAddress(address: string) {
  const family = isIP(address);

  if (family === 4) return !blocked.check(address, "ipv4");

  if (family !== 6 || !/^[23][0-9a-f]{3}:/i.test(address)) return false;

  return !blocked.check(address, "ipv6");
}

export async function resolveRelayTarget(
  host: string,
  resolve: (
    host: string,
    options: { all: true; verbatim: true },
  ) => Promise<{ address: string; family: number }[]> = lookup,
) {
  if (!/^[a-z0-9.:-]+$/i.test(host) || host.endsWith(".")) throw new Error("Invalid relay host");

  const addresses = isIP(host)
    ? [{ address: host, family: isIP(host) }]
    : await resolve(host, { all: true, verbatim: true });

  if (!addresses.length || addresses.some(({ address }) => !publicRelayAddress(address)))
    throw new Error("The browser relay only connects to public websites");

  // Pin the resolved address: connect must not perform a second DNS lookup.
  return addresses[0]!;
}
