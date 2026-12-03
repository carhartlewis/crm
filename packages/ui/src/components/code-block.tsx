import checkmark from "@carbon/icons/es/checkmark/16.js";
import copy from "@carbon/icons/es/copy/16.js";
import { codeToTokens, type Lang, type Theme, type ThemedToken } from "@pierre/highlights";
import { useState } from "react";
import { cn } from "../lib/utils";
import { Button } from "./button";
import { carbonIcon } from "./icon";

const CopyIcon = carbonIcon(copy);
const CopiedIcon = carbonIcon(checkmark);

/**
 * The syntax theme: each scope names a `--code-*` token from globals.css, so code follows the
 * light and dark themes with no colours of its own.
 */
const THEME: Theme = {
  name: "comp",
  appearance: "dark",
  cssVariables: { prefix: "--code-" },
  style: {
    syntax: {
      keyword: "keyword",
      preproc: "keyword",
      string: "string",
      "string.escape": "constant",
      "string.regex": "string",
      "string.special": "string",
      function: "function",
      constructor: "function",
      "variable.special": "keyword",
      number: "constant",
      boolean: "constant",
      constant: "constant",
      type: "type",
      enum: "type",
      namespace: "type",
      attribute: "type",
      tag: "keyword",
      comment: { color: "comment", font_style: "italic" },
      "comment.doc": { color: "comment", font_style: "italic" },
      punctuation: "punctuation",
      "punctuation.delimiter.jsx": "punctuation",
      operator: "punctuation",
    },
  },
};

const LANGUAGE_NAMES: Partial<Record<Lang, string>> = {
  typescript: "TypeScript",
  tsx: "TypeScript",
  javascript: "JavaScript",
  json: "JSON",
};

/** Each line's tokens; a token's colour is a `var(--code-…)` from the theme above. */
export function highlightLines(code: string, lang: Lang): readonly (readonly ThemedToken[])[] {
  return codeToTokens(code.replace(/\n$/, ""), { lang, theme: THEME }).tokens;
}

/** Shiki's italic flag. */
const ITALIC = 1;

export interface CodeBlockProps extends Omit<React.ComponentProps<"figure">, "children"> {
  readonly code: string;
  readonly lang?: Lang;
  /** The header's label; the language name by default. */
  readonly title?: string;
}

/**
 * Read-only code with syntax colours, line numbers and a copy button. Long lines wrap, so the
 * code never runs off a narrow panel. It loads the highlighter (WebAssembly), so load it with
 * `preloadable()` where it shows.
 */
export function CodeBlock({
  code,
  lang = "typescript",
  title,
  className,
  ...props
}: CodeBlockProps) {
  const lines = highlightLines(code, lang);
  const [copied, setCopied] = useState(false);

  const onCopy = () => {
    void navigator.clipboard.writeText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);

      return undefined;
    });
  };

  return (
    <figure
      data-slot="code-block"
      className={cn(
        "flex min-h-0 flex-col overflow-hidden rounded-lg bg-muted/40 ring-1 ring-foreground/10",
        className,
      )}
      {...props}
    >
      <figcaption className="flex h-9 shrink-0 items-center justify-between border-b border-foreground/10 pr-1.5 pl-3 select-none">
        <span className="text-caption text-muted-foreground">
          {title ?? LANGUAGE_NAMES[lang] ?? lang}
        </span>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={copied ? "Copied" : "Copy code"}
          onClick={onCopy}
        >
          {copied ? <CopiedIcon /> : <CopyIcon />}
        </Button>
      </figcaption>
      <pre className="min-h-0 flex-1 overflow-auto overscroll-contain py-3 font-mono text-xs leading-5 select-text">
        <code className="grid grid-cols-[auto_minmax(0,1fr)]">
          {lines.map((tokens, index) => (
            // oxlint-disable-next-line react/no-array-index-key -- a line's place is its identity: the code is read only.
            <span key={index} className="contents">
              <span
                aria-hidden
                className="pr-4 pl-3 text-right text-muted-foreground/60 tabular-nums select-none"
              >
                {index + 1}
              </span>
              <span className="pr-3 break-words whitespace-pre-wrap">
                {tokens.length === 0
                  ? "\n"
                  : tokens.map((token) => (
                      <span
                        key={token.offset}
                        style={{
                          color: token.color,
                          fontStyle: (token.fontStyle ?? 0) & ITALIC ? "italic" : undefined,
                        }}
                      >
                        {token.content}
                      </span>
                    ))}
              </span>
            </span>
          ))}
        </code>
      </pre>
    </figure>
  );
}
