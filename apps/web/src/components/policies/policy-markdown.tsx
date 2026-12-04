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
import chatIcon from "@carbon/icons/es/chat/16.js";
import aiIcon from "@carbon/icons/es/magic-wand/16.js";
import { SelectionActions, selectionMenuPlugin } from "./policy-selection-menu.tsx";
import { Textarea } from "@comp/ui/components/textarea";
import { changedSections } from "./changed-sections.ts";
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
  change,
  quote,
  ask,
  disabled,
}: {
  text: string;
  previousText?: string;
  change: (text: string) => void;
  quote: (text: string) => void;
  ask: (text: string) => void;
  disabled: boolean;
}) {
  const [source, setSource] = useState(false);

  const [error, setError] = useState("");

  const highlighted = useRef(false);
  const versionText = previousText === undefined ? undefined : text;

  const highlight = useCallback(
    (root: HTMLElement | null) => {
      if (!root || highlighted.current || previousText === undefined || versionText === undefined)
        return;
      const changed = changedSections(previousText, versionText);

      const paint = () => {
        const blocks = root.querySelectorAll<HTMLElement>(
          ".policy-markdown-body[contenteditable] > *",
        );

        if (!blocks.length) return false;
        highlighted.current = true;
        let section = 0;

        for (const block of blocks) {
          if (/^H[1-6]$/.test(block.tagName)) section++;

          if (changed.has(section)) block.dataset.agentEdit = "";
        }

        return true;
      };

      if (paint()) return;

      const observer = new MutationObserver(() => {
        if (paint()) observer.disconnect();
      });

      observer.observe(root, { subtree: true, childList: true });

      return () => observer.disconnect();
    },
    [previousText, versionText],
  );

  return (
    <section aria-label="Policy text" ref={highlight}>
      <style>{editorStyles}</style>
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
            {
              label: "Comment",
              icon: chatIcon,
              onSelect: (selection) => quote(selection.text.slice(0, 4000)),
            },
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
