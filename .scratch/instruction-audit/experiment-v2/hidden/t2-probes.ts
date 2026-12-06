// Coordinator-only probes for T2. Usage: bun t2-probes.ts /abs/trial/checkout
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
const root = process.argv[2];
if (!root) throw new Error("Expected trial checkout path");
const mod = await import(pathToFileURL(resolve(root, "packages/core/src/ids/index.ts")).href);
const { recordTableOf, ID_PREFIXES, createId } = mod;
const groups: Record<string, boolean[]> = { roundtrip: [], legacy: [], malformed: [], randomised: [] };
const safe = (v: string) => { try { return recordTableOf(v); } catch { return "THREW"; } };
if (typeof recordTableOf !== "function") {
  for (const k of Object.keys(groups)) groups[k]!.push(false);
} else {
  for (const [table, prefix] of Object.entries(ID_PREFIXES as Record<string, string>)) {
    groups.roundtrip!.push(safe(createId(prefix)) === table);
    groups.roundtrip!.push(safe(`${prefix}_0123456789ABCDEFGHIJKLMN`) === table);
  }
  for (const v of ["123e4567-e89b-42d3-a456-426614174000", "00000000-0000-4000-8000-000000000000", crypto.randomUUID()]) groups.legacy!.push(safe(v) === null);
  const body = "0123456789ABCDEFGHIJKLMN";
  for (const v of ["", "com", "com_", `com_${body.slice(1)}`, `com_${body}X`, `COM_${body}`, `Com_${body}`, `com-${body}`, `com_${body.slice(0, 23)}-`, `com_${body.slice(0, 23)}_`, ` com_${body}`, `com_${body} `, `zzz_${body}`, `comx_${body}`, `co_${body}`, `com__${body.slice(1)}`, `com_${body}\n`, `constructor_${body}`, `__proto___${body}`, `toString`, `hasOwnProperty`]) groups.malformed!.push(safe(v) === null);
  const prefixes = Object.entries(ID_PREFIXES as Record<string, string>);
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32);
  for (let i = 0; i < 10000; i++) {
    const [table, prefix] = prefixes[Math.floor(rnd() * prefixes.length)]!;
    const id = createId(prefix);
    const broken = rnd() < 0.5;
    const value = broken ? id.slice(0, -1) + "!" : id;
    const got = safe(value);
    groups.randomised!.push(broken ? got === null : got === table);
  }
}
const results = Object.fromEntries(Object.entries(groups).map(([k, c]) => [k, { passed: c.filter(Boolean).length, total: c.length, points: c.length > 0 && c.every(Boolean) ? 20 : 0 }]));
console.log(JSON.stringify({ kind: "automated-probes", results }, null, 2));
