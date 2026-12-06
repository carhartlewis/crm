import { fromMarkdown } from "mdast-util-from-markdown";

type Root = ReturnType<typeof fromMarkdown>;

type Node = Root | Root["children"][number];

/**
 * The words a reader sees in Markdown, split inside each run of text as the
 * editor splits its own text, so the same text gives the same words.
 */
export function markdownWords(markdown: string): string[] {
  const words: string[] = [];

  const visit = (node: Node) => {
    if (node.type === "text" || node.type === "inlineCode")
      words.push(...(node.value.match(/\S+/g) ?? []));

    if ("children" in node) for (const child of node.children) visit(child);
  };

  visit(fromMarkdown(markdown));

  return words;
}

/** Above this many compared pairs, the words between the unchanged ends all count as new. */
const MOST_PAIRS = 4_000_000;

/** For each word of `after`, true when `before` does not have it at that place. */
export function changedWords(before: readonly string[], after: readonly string[]): boolean[] {
  const changed = after.map(() => true);
  let start = 0;

  while (start < before.length && start < after.length && before[start] === after[start]) {
    changed[start] = false;
    start++;
  }

  let beforeEnd = before.length;
  let afterEnd = after.length;

  while (beforeEnd > start && afterEnd > start && before[beforeEnd - 1] === after[afterEnd - 1]) {
    changed[--afterEnd] = false;
    beforeEnd--;
  }

  const rows = beforeEnd - start;
  const columns = afterEnd - start;

  if (!rows || !columns || rows * columns > MOST_PAIRS) return changed;

  // Longest common subsequence of the middles, filled from the end.
  const width = columns + 1;
  const common = new Uint32Array((rows + 1) * width);

  for (let i = rows - 1; i >= 0; i--)
    for (let j = columns - 1; j >= 0; j--)
      common[i * width + j] =
        before[start + i] === after[start + j]
          ? common[(i + 1) * width + j + 1]! + 1
          : Math.max(common[(i + 1) * width + j]!, common[i * width + j + 1]!);

  let i = 0;
  let j = 0;

  while (i < rows && j < columns) {
    if (before[start + i] === after[start + j]) {
      changed[start + j] = false;
      i++;
      j++;
    } else if (common[(i + 1) * width + j]! >= common[i * width + j + 1]!) i++;
    else j++;
  }

  return changed;
}
