import {
  MDXEditor,
  headingsPlugin,
  listsPlugin,
  quotePlugin,
  tablePlugin,
  thematicBreakPlugin,
  markdownShortcutPlugin,
  linkPlugin,
  linkDialogPlugin,
} from "@mdxeditor/editor";
import editorStyles from "@mdxeditor/editor/style.css" with { type: "text" };
import aiIcon from "@carbon/icons/es/magic-wand/16.js";
import { SelectionActions, selectionMenuPlugin } from "./policy-selection-menu.tsx";
import { Textarea } from "@comp/ui/components/textarea";
import { changedWords, markdownWords } from "./changed-words.ts";
import { useCallback, useRef, useState } from "react";

const plugins = [
  headingsPlugin(),
  listsPlugin(),
  quotePlugin(),
  tablePlugin(),
  thematicBreakPlugin(),
  linkPlugin(),
  linkDialogPlugin(),
  markdownShortcutPlugin(),
  selectionMenuPlugin(),
];

export default function PolicyMarkdown({
  text,
  previousText,
  onHighlight,
  change,
  ask,
  disabled,
}: {
  text: string;
  previousText?: string;
  onHighlight?: () => void;
  change: (text: string) => void;
  ask: (text: string) => void;
  disabled: boolean;
}) {
  const [source, setSource] = useState(false);

  const [error, setError] = useState("");

  const highlighted = useRef(false);
  const bands = useRef<HTMLDivElement>(null);

  const highlight = useCallback(
    (root: HTMLElement | null) => {
      if (!root || highlighted.current || previousText === undefined) return;

      const paint = () => {
        const body = root.querySelector<HTMLElement>(".policy-markdown-body[contenteditable]");
        const layer = bands.current;

        if (!body?.childElementCount || !layer) return false;
        highlighted.current = true;
        onHighlight?.();
        drawBands(root, body, layer, markdownWords(previousText));

        return true;
      };

      if (paint()) return;

      const observer = new MutationObserver(() => {
        if (paint()) observer.disconnect();
      });

      observer.observe(root, { subtree: true, childList: true });

      return () => observer.disconnect();
    },
    [previousText, onHighlight],
  );

  return (
    <section aria-label="Policy text" className="relative isolate" ref={highlight}>
      <style>{editorStyles}</style>
      <div aria-hidden className="policy-edit-bands" ref={bands} />
      {error && <output>{error}</output>}
      {source ? (
        <Textarea
          aria-label="Markdown source"
          className="min-h-80"
          disabled={disabled}
          onChange={(event) => change(event.target.value)}
          value={text}
        />
      ) : (
        <SelectionActions
          value={[
            { label: "Ask Comp AI", icon: aiIcon, onSelect: (selection) => ask(selection.text) },
          ]}
        >
          <MDXEditor
            className="policy-markdown"
            contentEditableClassName="policy-markdown-body min-h-64 outline-none"
            markdown={text}
            onChange={(next, initial) => {
              if (!initial) change(next);
            }}
            onError={() => {
              setError("Edit this passage in Markdown source.");
              setSource(true);
            }}
            placeholder="Start writing…"
            plugins={plugins}
            readOnly={disabled}
            suppressHtmlProcessing
          />
        </SelectionActions>
      )}
    </section>
  );
}

/** How long a band sweeps its words, as the band's animation in styles.css. */
const SWEEP_MS = 1500;

/**
 * A highlighter band sweeps across each word the agent added or rewrote. The
 * bands sit in their own layer under the text, so the editor's own text is
 * never touched while someone may have their cursor in it.
 */
function drawBands(root: HTMLElement, body: HTMLElement, layer: HTMLElement, before: string[]) {
  const words: { node: Text; start: number; end: number; word: string }[] = [];
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!(node instanceof Text)) continue;

    for (const match of node.data.matchAll(/\S+/g))
      words.push({ node, start: match.index, end: match.index + match[0].length, word: match[0] });
  }

  const changed = changedWords(
    before,
    words.map(({ word }) => word),
  );

  const origin = root.getBoundingClientRect();
  const range = document.createRange();
  const fragment = document.createDocumentFragment();

  for (let index = 0; index < words.length; index++) {
    if (!changed[index]) continue;
    const first = words[index]!;
    let last = first;

    // One band for a run of new words in the same text, spaces included.
    while (changed[index + 1] && words[index + 1]!.node === first.node) last = words[++index]!;

    range.setStart(first.node, first.start);
    range.setEnd(last.node, last.end);

    for (const rect of range.getClientRects()) {
      const band = document.createElement("span");
      band.style.left = `${rect.left - origin.left}px`;
      band.style.top = `${rect.top - origin.top}px`;
      band.style.width = `${rect.width}px`;
      band.style.height = `${rect.height}px`;
      fragment.append(band);
    }
  }

  layer.replaceChildren(fragment);
  setTimeout(() => layer.replaceChildren(), SWEEP_MS + 100);
}
