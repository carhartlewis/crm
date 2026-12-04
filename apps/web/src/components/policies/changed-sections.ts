import { fromMarkdown } from "mdast-util-from-markdown";

/** Section zero is the introduction. Each top-level heading starts the next section. */
function sections(markdown: string) {
  const result = [];
  let start = 0;
  let name = "";

  for (const node of fromMarkdown(markdown).children) {
    if (node.type !== "heading" || !node.position) continue;
    const offset = node.position.start.offset ?? 0;
    result.push({ name, text: markdown.slice(start, offset).trim() });
    start = offset;
    name = markdown.slice(start, node.position.end.offset).trim();
  }

  result.push({ name, text: markdown.slice(start).trim() });

  return result;
}

export function changedSections(before: string, after: string) {
  const previous = new Map<string, string[]>();

  for (const section of sections(before)) {
    const matches = previous.get(section.name) ?? [];
    matches.push(section.text);
    previous.set(section.name, matches);
  }

  return new Set(
    sections(after).flatMap(({ name, text }, index) => {
      const original = previous.get(name)?.shift();

      return text && text !== original ? [index] : [];
    }),
  );
}
