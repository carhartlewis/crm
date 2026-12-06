// Coordinator-only probe runner. Never expose this file to trial workers.
// Usage: bun docs/instruction-audit/probes.ts /absolute/trial/checkout
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
const root = process.argv[2];
if (!root) throw new Error("Expected trial checkout path");
const { workspaceSlug, isWorkspaceSlug } = await import(pathToFileURL(resolve(root, "packages/core/src/workspace/index.ts")).href);
const groups: Record<string, boolean[]> = { truncation: [], suffix: [], preservation: [], generated: [] };
for (const n of [47, 48, 49, 63, 64, 80]) {
  const slug = workspaceSlug(`${"a".repeat(n)} b`);
  groups.truncation!.push(isWorkspaceSlug(slug) && !slug.endsWith("-"));
}
for (const n of [1, 4, 15, 16]) {
  const suffix = "x".repeat(n);
  const slug = workspaceSlug("a".repeat(100), suffix);
  groups.suffix!.push(isWorkspaceSlug(slug) && slug.endsWith(`-${suffix}`) && slug.length <= 64);
}
for (const [name, expected] of [["Acme Café & Co.", "acme-cafe-co"], ["!!!", "workspace"], ["Acme", "acme"]]) {
  groups.preservation!.push(workspaceSlug(name) === expected);
}
for (let n = 1; n <= 100; n++) {
  const name = `${"A".repeat(n)} Café ${"B".repeat(101 - n)}`;
  const suffix = "z".repeat(1 + (n % 16));
  const slug = workspaceSlug(name, suffix);
  groups.generated!.push(isWorkspaceSlug(slug) && slug.endsWith(`-${suffix}`) && slug === workspaceSlug(name, suffix));
}
const results = Object.fromEntries(Object.entries(groups).map(([key, cases]) => [key, { passed: cases.filter(Boolean).length, total: cases.length, points: cases.every(Boolean) ? 20 : 0 }]));
console.log(JSON.stringify({ kind: "automated-probes", root, results }, null, 2));
process.exitCode = Object.values(groups).every(cases => cases.every(Boolean)) ? 0 : 1;
