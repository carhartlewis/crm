/**
 * Each item with a React key from its text, for lists whose text may repeat, such as two steps
 * named "Send email": the text itself, then `text#2`, `text#3` for each repeat. A key stays with
 * its item when other items come or go.
 */
export function keyedByText<T>(
  items: readonly T[],
  text: (item: T) => string,
): { key: string; item: T }[] {
  const seen = new Map<string, number>();

  return items.map((item) => {
    const name = text(item);
    const count = (seen.get(name) ?? 0) + 1;

    seen.set(name, count);

    return { key: count === 1 ? name : `${name}#${count}`, item };
  });
}

/** Each line with a React key from its text; see `keyedByText`. */
export function keyedLines(lines: readonly string[]): { key: string; item: string }[] {
  return keyedByText(lines, (line) => line);
}
