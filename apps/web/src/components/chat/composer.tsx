import {
  composerPrompts,
  mentionedFramework,
  localComposerPrompts,
  type ComposerFramework,
  type ComposerContext,
} from "@comp/core/chat";
import { EditorContent, useEditor } from "@tiptap/react";
import { Document } from "@tiptap/extension-document";
import { Paragraph } from "@tiptap/extension-paragraph";
import { Text } from "@tiptap/extension-text";
import { HardBreak } from "@tiptap/extension-hard-break";
import { UndoRedo } from "@tiptap/extensions";
import { useQuery } from "@tanstack/react-query";
import type { Editor, JSONContent } from "@tiptap/core";
import { flushSync } from "react-dom";
import { InlineConnection, parseRichDraft } from "./inline-connection.ts";
import { parseMention } from "../../lib/composer-connections.ts";
import { recommendations } from "../../lib/chat-api.ts";

import {
  ComposerMenuRow,
  CONNECTIONS_ACTION,
  type ComposerApp,
  UPLOAD_ACTION,
} from "./composer-menu-row.tsx";
import arrowLeft from "@carbon/icons/es/arrow--left/16.js";
import add from "@carbon/icons/es/add/16.js";
import {
  type ChatStatus,
  PromptInput,
  PromptInputBody,
  PromptInputAttachments,
  PromptInputButton,
  PromptInputCommands,
  PromptInputEmoji,
  PromptInputFooter,
  PromptInputSubmit,
  PromptInputMenu,
  PromptInputTools,
} from "@comp/ui/components/ai-elements/prompt-input";
import { carbonIcon } from "@comp/ui/components/icon";
import {
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useImperativeHandle,
  useContext,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import {
  type Attachment,
  checkFiles,
  FILE_ACCEPT,
  releasePreviews,
  toAttachment,
} from "../../lib/attachments.ts";
import {
  type EmojiMatch,
  type EmojiQuery,
  emojiInsertion,
  emojiQuery,
  loadedEmoji,
  loadEmoji,
  matchEmoji,
} from "../../lib/emoji.ts";

import {
  commandFor,
  matchCommands,
  type SlashCommand,
  slashQuery,
} from "../../lib/slash-commands.ts";

import { ArtifactContext, withArtifact } from "./artifact-context.ts";
import close from "@carbon/icons/es/close/16.js";
import { Button } from "@comp/ui/components/button";

function focusSearch(input: HTMLInputElement | null) {
  input?.focus();
}

function inlineText(value: string) {
  const nodes: { type: string; text?: string }[] = [];

  for (const [index, line] of value.split("\n").entries()) {
    if (index) nodes.push({ type: "hardBreak" });

    if (line) nodes.push({ type: "text", text: line });
  }

  return nodes;
}

function draftDocument(value: string) {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: inlineText(value) }],
  };
}

function insertMention(
  editor: Editor,
  app: Pick<ComposerApp, "id" | "name" | "key" | "logo">,
  from: number,
  to: number,
) {
  const before = editor.state.doc.textBetween(Math.max(0, from - 1), from);

  const nodes: JSONContent[] = [
    {
      type: InlineConnection.name,
      attrs: { id: app.id, name: app.name, key: app.key ?? "", logo: app.logo ?? null },
    },
    { type: "text", text: " " },
  ];

  if (before.trim()) nodes.unshift({ type: "text", text: " " });
  editor.commands.insertContentAt({ from, to }, nodes);
  editor.view.focus();
}

function readDraft(key: string) {
  try {
    return localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

function saveDraft(key: string, value: string) {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    /* Storage can be unavailable in private sessions. */
  }
}

const CloseIcon = carbonIcon(close);

const BackIcon = carbonIcon(arrowLeft);
const AddIcon = carbonIcon(add);

const NO_CONNECTIONS: readonly ComposerApp[] = [];

const NO_COMMANDS: readonly SlashCommand[] = [];

export interface ComposerProps {
  readonly connections?: readonly ComposerApp[];
  readonly context?: ComposerContext | undefined;
  readonly showUpload?: boolean;
  readonly frameworks?: readonly ComposerFramework[] | undefined;
  readonly draftKey: string;
  readonly chatId?: string;
  /** The message: its text (trimmed) and any files the person attached. */
  readonly onSend: (text: string, files: readonly Attachment[]) => void;
  /** Stops the agent's turn; the submit button becomes Stop while it works. */
  readonly onStop?: () => void;
  readonly status?: ChatStatus;
  readonly disabled?: boolean;
  /** Puts the caret in the composer when it appears: chat is keyboard-first. */
  readonly focusOnMount?: boolean;
  /** Controls beside Send, such as the permission mode. */
  readonly tools?: ReactNode;
  /** Runs once when the person starts typing, such as prewarming a session. */
  readonly onTypingStart?: () => void;
  /** The text field, for putting a message back to edit. */
  readonly fieldRef?: RefObject<((text: string) => void) | null>;
  /** What `/` offers. A sent message that names one runs it instead of sending. */
  readonly commands?: readonly SlashCommand[];
  /** The empty field's hint while the agent is idle. */
  readonly placeholder?: string;
}

export function Composer(props: ComposerProps) {
  return <ComposerEditor key={props.draftKey} {...props} />;
}

function ComposerEditor({
  context,
  showUpload = false,
  frameworks,
  connections = NO_CONNECTIONS,
  draftKey,
  chatId,
  onSend,
  onStop,
  status = "ready",
  disabled = false,
  focusOnMount = false,
  tools,
  onTypingStart,
  fieldRef,
  commands = NO_COMMANDS,
  placeholder = "Work on anything",
}: ComposerProps) {
  const artifact = useContext(ArtifactContext);
  const working = status === "streaming" || status === "submitted";
  const [initialValue] = useState(() => readDraft(draftKey));
  const [value, setValue] = useState(initialValue);
  const hasText = !!value.trim();
  const [intent, setIntent] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const searchField = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState("");
  const [palette, setPalette] = useState(false);
  const [browseApps, setBrowseApps] = useState(false);
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState(true);
  const quietDraft = useRef(Boolean(initialValue));

  const dismissDraft = () => {
    quietDraft.current = true;
    setDismissed(true);
    clearTimeout(timer.current);
  };

  const [atEnd, setAtEnd] = useState(true);

  const framework =
    !context && frameworks && value.length <= 256
      ? mentionedFramework(value, frameworks)
      : undefined;

  const subject = framework
    ? { kind: "framework", id: framework.id, name: framework.name }
    : context;

  const initial = useQuery(recommendations(draftKey, chatId ?? null, "", subject));

  const prefix = value.trim().toLowerCase();

  const showPresets =
    focused &&
    atEnd &&
    !working &&
    !disabled &&
    !dismissed &&
    !palette &&
    value.length <= 256 &&
    !/[\r\n]/.test(value) &&
    !/^[:/]/.test(prefix);

  const suggest = showPresets && prefix.length > 0;

  const presets = initial.data?.length ? initial.data : composerPrompts(subject);
  const completions = suggest ? localComposerPrompts(presets, value, !!framework) : [];
  const needsRanking = suggest && !completions.length && !!intent && intent === value.trim();

  const ranked = useQuery({
    ...recommendations(draftKey, chatId ?? null, intent, subject),
    enabled: needsRanking,
  });

  const semantic = needsRanking ? ranked.data?.[0] : undefined;

  const prompts = suggest
    ? [
        ...new Set([
          ...(semantic && semantic.toLowerCase() !== prefix ? [semantic] : []),
          ...completions,
          ...(!semantic && completions.length === 0 && prefix.length <= 3
            ? presets.filter((prompt) => prompt.toLowerCase() !== prefix).slice(0, 2)
            : []),
        ]),
      ].slice(0, 3)
    : [];

  const apps = new Map(connections.map((app) => [app.id, app]));

  const pickApp = (app: ComposerApp) => {
    if (!editor) return;

    if (app.key) insertMention(editor, app, editor.state.selection.from, editor.state.selection.to);
    else app.open?.(editor.state.selection.from);
    dismissDraft();
  };

  const connectedPresets = connections.slice(0, 4);

  const options = showPresets
    ? [
        ...prompts,
        ...(showUpload ? [UPLOAD_ACTION] : []),
        ...(connections.length ? [CONNECTIONS_ACTION] : []),
        ...connectedPresets.map((app) => app.id),
      ]
    : [];

  const previousMenu = useRef({ palette: false, search: "", row: 0 });

  const openApps = () => {
    previousMenu.current = { palette, search, row: active };
    setSearch("");
    setRowIndex(0);
    selectPrompt(undefined);
    setBrowseApps(true);
    setPalette(true);
  };

  const pickSuggestion = (option: string | undefined) => {
    const app = option ? apps.get(option) : undefined;

    if (app) pickApp(app);
    else if (option === CONNECTIONS_ACTION) openApps();
    else if (option === UPLOAD_ACTION) picker.current?.click();
    else if (option) setText(option);
  };

  const [files, setFiles] = useState<readonly Attachment[]>([]);
  const picker = useRef<HTMLInputElement>(null);

  // The `/` menu: open while only `/name` is typed, until Escape or a pick.
  const [query, setQuery] = useState<string | null>(null);
  const [rowIndex, setRowIndex] = useState(0);
  const [selectedPrompt, selectPrompt] = useState<string>();

  const active =
    selectedPrompt && options.includes(selectedPrompt) ? options.indexOf(selectedPrompt) : rowIndex;

  const setActive = (index: number) => {
    setRowIndex(index);
    selectPrompt(palette ? undefined : options[index]);
  };

  const matches = palette
    ? matchCommands(search, commands)
    : query === null
      ? []
      : matchCommands(query, commands);

  // The `:` emoji menu: open while a `:name` ends at the caret, until Escape or a pick.
  const [emojiAt, setEmojiAt] = useState<EmojiQuery | null>(null);
  const [catalog, setCatalog] = useState(loadedEmoji);
  const emoji = emojiAt && catalog ? matchEmoji(emojiAt.query, catalog) : [];

  const needle = search.trim().toLowerCase();

  const matchingApps = palette
    ? connections.filter((app) =>
        [app.name, app.description, app.key].some((field) => field?.toLowerCase().includes(needle)),
      )
    : [];

  const listedApps = browseApps || needle ? matchingApps : matchingApps.slice(0, 4);

  const actions = palette
    ? [
        ...(!browseApps && showUpload && UPLOAD_ACTION.toLowerCase().includes(needle)
          ? [UPLOAD_ACTION]
          : []),
        ...(!browseApps && connections.length && CONNECTIONS_ACTION.toLowerCase().includes(needle)
          ? [CONNECTIONS_ACTION]
          : []),
        ...listedApps.map((app) => app.id),
        ...(!browseApps ? presets.filter((prompt) => prompt.toLowerCase().includes(needle)) : []),
        ...(!browseApps ? matches.map((command) => command.name) : []),
      ]
    : [];

  const rows = palette ? actions.length : emoji.length || matches.length || options.length;
  const menuOpen = rows > 0;

  const [editorContent] = useState(() => {
    try {
      const stored = parseRichDraft(JSON.parse(readDraft(draftKey + ":document") || "null"));

      if (stored.text === initialValue)
        return {
          type: "doc",
          content: stored.doc.content.map((p) => ({
            type: p.type,
            content: [...(p.content ?? [])],
          })),
        };
    } catch {
      /* Use the plain draft if its rich copy is unavailable. */
    }

    return draftDocument(initialValue);
  });

  const editor = useEditor(
    {
      extensions: [Document, Paragraph, Text, HardBreak, UndoRedo, InlineConnection],
      content: editorContent,
      shouldRerenderOnTransaction: false,
      editorProps: {
        attributes: {
          role: "textbox",
          "aria-label": "Message",
          "aria-multiline": "true",
          class: "composer-editor",
          "data-chat-editor": "",
        },
        handleDrop: (_view, event) => !!event.dataTransfer?.files.length,
      },
      onCreate: ({ editor: instance }) => {
        const pending = readDraft(draftKey + ":new-mention");

        if (pending) {
          try {
            const app = parseMention(JSON.parse(pending));

            const position = Math.max(
              1,
              Math.min(app.position, instance.state.doc.content.size - 1),
            );

            insertMention(instance, app, position, position);
            dismissDraft();
          } catch {
            // An expired or malformed return must leave the existing draft usable.
          } finally {
            saveDraft(draftKey + ":new-mention", "");
          }
        }

        if (
          focusOnMount &&
          document.hasFocus() &&
          document.activeElement === document.body &&
          matchMedia("(pointer:fine)").matches
        )
          instance.commands.focus("end");
      },
      onFocus: () => setFocused(true),
      onBlur: () => {
        setFocused(false);
        setDismissed(true);
      },
      onDestroy: () => clearTimeout(timer.current),
      onUpdate: ({ editor: instance }) => {
        const text = instance.getText({ blockSeparator: "\n" });
        setValue(text);
        saveDraft(draftKey, text);
        saveDraft(
          draftKey + ":document",
          instance.state.doc.textContent !== text && !instance.isEmpty
            ? JSON.stringify({ text, doc: instance.getJSON() })
            : "",
        );
        setQuery(slashQuery(text));
        setRowIndex(0);
        selectPrompt(undefined);

        if (instance.isEmpty) quietDraft.current = false;
        setFocused(instance.isFocused);
        setDismissed(quietDraft.current || instance.isEmpty);

        if (text.includes(":") && !catalog) void loadEmoji().then(setCatalog, () => {});
        const sel = instance.state.selection;
        setEmojiAt(sel.empty ? emojiQuery(text, sel.from - 1) : null);
        clearTimeout(timer.current);

        if (
          !working &&
          !quietDraft.current &&
          !palette &&
          text.trim().length >= 4 &&
          text.length <= 256 &&
          !/[\r\n]/.test(text) &&
          !/^[:/]/.test(text.trim())
        )
          timer.current = setTimeout(() => setIntent(text.trim()), 90);

        if (text) onTypingStart?.();
      },
      onSelectionUpdate: ({ editor: instance }) => {
        const sel = instance.state.selection;
        setAtEnd(sel.empty && sel.to === instance.state.doc.content.size - 1);
        setEmojiAt(sel.empty ? emojiQuery(instance.getText(), sel.from - 1) : null);
      },
    },
    [draftKey],
  );

  const setText = (text: string) => {
    editor?.commands.setContent(draftDocument(text));
    editor?.commands.focus("end");
    dismissDraft();
  };

  useImperativeHandle(fieldRef, () => setText);

  const pickEmoji = (match: EmojiMatch | undefined) => {
    if (!match || !emojiAt || !editor) return;
    editor.view.dispatch(
      editor.state.tr.insertText(
        emojiInsertion(value, emojiAt, match.glyph),
        emojiAt.start + 1,
        emojiAt.end + 1,
      ),
    );
    editor.commands.focus();
    setEmojiAt(null);
  };

  const pick = (command: SlashCommand | undefined) => {
    if (!command) return;

    // A skill waits for what it should work on; the rest run now.
    if (command.takesText) {
      setText(`/${command.name} `);

      return;
    }

    setText("");
    command.run("");
  };

  const attach = (picked: readonly File[]) => {
    const { accepted, refused } = checkFiles(picked, files.length);

    if (refused.length > 0) toast.error(refused.join(". "));

    if (accepted.length > 0) {
      dismissDraft();
      setFiles((held) => [...held, ...accepted.map(toAttachment)]);
    }
  };

  // A pasted screenshot is attached; pasted text goes in the box as usual.
  const onPaste = (event: ClipboardEvent<HTMLDivElement>) => {
    const pasted = [...event.clipboardData.files];

    const text = event.clipboardData.getData("text/plain").replace(/\r\n?/g, "\n");

    if (!text && !pasted.length) return;

    event.preventDefault();

    if (text) {
      dismissDraft();
      editor?.commands.insertContent(inlineText(text));
    }

    if (pasted.length) attach(pasted);
  };

  const onDrop = (event: DragEvent<HTMLFormElement>) => {
    const dropped = [...event.dataTransfer.files];

    if (dropped.length === 0) return;

    event.preventDefault();
    attach(dropped);
  };

  const pickAction = (action: string | undefined) => {
    if (action === CONNECTIONS_ACTION) return openApps();
    const app = action ? apps.get(action) : undefined;
    flushSync(() => setPalette(false));
    editor?.view.focus();

    if (action === UPLOAD_ACTION) picker.current?.click();
    else if (action && presets.includes(action))
      setText(value.trim() ? `${value}\n${action}` : action);
    else if (app) pickApp(app);
    else pick(commands.find((cmd) => cmd.name === action));
  };

  const closeMenu = () => {
    const previous = previousMenu.current;
    const restoreSearch = browseApps && previous.palette;
    flushSync(() => {
      setPalette(restoreSearch);
      setSearch(browseApps ? previous.search : "");
      setRowIndex(browseApps ? previous.row : 0);
      selectPrompt(undefined);

      if (browseApps) setDismissed(false);
      else dismissDraft();
      setBrowseApps(false);
    });

    if (restoreSearch) searchField.current?.focus();
    else editor?.view.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;

    if (event.shiftKey && event.key === "Tab") return;

    if (palette && event.key === "Escape") {
      event.preventDefault();

      closeMenu();

      return;
    }

    if (menuOpen && !event.nativeEvent.isComposing) {
      const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];

      if (step !== undefined) {
        event.preventDefault();
        setActive((Math.min(active, rows - 1) + step + rows) % rows);

        return;
      }

      if (
        !event.shiftKey &&
        ((event.key === "Enter" && (palette || emoji.length || matches.length || selectedPrompt)) ||
          (event.key === "Tab" &&
            (completions.length ||
              semantic ||
              palette ||
              selectedPrompt ||
              emoji.length ||
              matches.length)))
      ) {
        event.preventDefault();

        const index = Math.min(active, rows - 1);

        if (palette) pickAction(actions[index]);
        else if (!emoji.length && !matches.length) pickSuggestion(options[index]);
        else if (emoji.length > 0) pickEmoji(emoji[index]);
        else pick(matches[index]);

        return;
      }

      if (event.key === "Escape") {
        event.preventDefault();
        setQuery(null);
        dismissDraft();
        setPalette(false);
        setEmojiAt(null);

        return;
      }
    }

    if (event.key === "Enter" && !event.nativeEvent.isComposing) {
      event.preventDefault();

      if (event.shiftKey && !palette) editor?.commands.setHardBreak();
      else if (!disabled && !palette) event.currentTarget.closest("form")?.requestSubmit();

      return;
    }

    if (event.key === "Escape" && working && onStop) {
      event.preventDefault();
      onStop();
    }
  };

  return (
    <PromptInput
      menu={
        palette || (!emoji.length && !matches.length && options.length > 0) ? (
          <PromptInputMenu
            label={palette ? "Add to message" : "Suggested prompts"}
            slot={palette ? "composer-actions" : "composer-options"}
            items={palette ? actions : options}
            itemKey={(p) => p}
            groupLabel={(item) => {
              const app = apps.get(item);

              if (app) return app.key ? "Connected apps" : "Discover connections";

              if (palette ? presets.includes(item) : prompts.includes(item))
                return "Suggested prompts";

              if (palette && matches.some((command) => command.name === item)) return "Commands";

              return "";
            }}
            renderItem={(item) => <ComposerMenuRow item={item} app={apps.get(item)} />}
            active={active}
            onActive={setActive}
            onPick={(i) => {
              if (palette) pickAction(actions[i]);
              else pickSuggestion(options[i]);
            }}
          />
        ) : emoji.length > 0 ? (
          <PromptInputEmoji
            emoji={emoji}
            active={Math.min(active, emoji.length - 1)}
            onActive={setActive}
            onPick={(index) => pickEmoji(emoji[index])}
          />
        ) : (
          <PromptInputCommands
            commands={matches}
            active={Math.min(active, matches.length - 1)}
            onActive={setActive}
            onPick={(index) => pick(matches[index])}
          />
        )
      }
      onSubmit={() => {
        if (disabled) return;
        const message = editor?.getText({ blockSeparator: "\n" }).trim() ?? "";

        if (!message && files.length === 0) return;

        const outgoing =
          editor
            ?.getText({
              blockSeparator: "\n",
              textSerializers: {
                connectionMention: ({ node }) => {
                  const ref = apps.get(node.attrs.id)?.key ?? node.attrs.key;

                  return ref && ref.toLowerCase() !== node.attrs.name.toLowerCase()
                    ? `@${node.attrs.name} (${ref})`
                    : `@${node.attrs.name}`;
                },
              },
            })
            .trim() ?? message;

        editor?.commands.clearContent();
        setPalette(false);
        setQuery(null);
        setEmojiAt(null);

        const typed = commandFor(message, commands);

        if (typed) {
          typed.command.run(typed.rest);

          return;
        }

        setFiles([]);

        onSend(withArtifact(outgoing, artifact?.attached ?? artifact?.active ?? null), files);
        artifact?.clear();
      }}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes("Files")) event.preventDefault();
      }}
      onDrop={onDrop}
    >
      <PromptInputAttachments
        attachments={files.map((file) => ({
          id: file.id,
          name: file.filename,
          src: file.previewUrl,
          bytes: file.file.size,
        }))}
        onRemove={(id) => {
          releasePreviews(files.filter((file) => file.id === id));
          setFiles((held) => held.filter((file) => file.id !== id));
        }}
      />
      {artifact?.attached && (
        <div className="mx-3 mt-2 flex min-w-0 items-center gap-2 border-l-2 pl-2 text-xs">
          <span className="truncate" title={artifact.attached.quote}>
            {artifact.attached.quote || artifact.attached.title}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Remove artifact reference"
            onClick={artifact.clear}
          >
            <CloseIcon />
          </Button>
        </div>
      )}
      <PromptInputBody>
        <div
          className="composer-field"
          inert={disabled}
          onKeyDownCapture={(event) => {
            onKeyDown(event);

            if (event.defaultPrevented) event.stopPropagation();
          }}
          onPasteCapture={(event) => {
            if (!palette) onPaste(event);

            if (event.defaultPrevented) event.stopPropagation();
          }}
        >
          {palette && (
            <input
              aria-label="Search composer actions"
              placeholder={browseApps ? "Search connections…" : "Type to search…"}
              className="composer-search"
              ref={(input) => {
                searchField.current = input;
                focusSearch(input);
              }}
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setActive(0);
              }}
            />
          )}
          <div
            hidden={palette}
            onPointerDown={() => {
              if (!quietDraft.current || !value) {
                setFocused(true);
                setAtEnd(editor?.state.selection.to === (editor?.state.doc.content.size ?? 0) - 1);
                setDismissed(false);
              }
            }}
          >
            {!value && (
              <span aria-hidden="true" className="composer-hint">
                {working ? "Add to this, or ask something else" : placeholder}
              </span>
            )}
            <EditorContent editor={editor} />
            {!palette &&
              prompts[active]?.toLowerCase().startsWith(value.toLowerCase()) &&
              value && (
                <span aria-hidden="true" className="composer-hint">
                  <span className="invisible">{value}</span>
                  {prompts[active]?.slice(value.length)} ⇥
                </span>
              )}
          </div>
        </div>
      </PromptInputBody>
      <PromptInputFooter>
        <PromptInputTools>
          <PromptInputButton
            tooltip={palette ? (browseApps ? "Back" : "Close menu") : "Add to message"}
            aria-label={palette ? (browseApps ? "Back" : "Close menu") : "Add to message"}
            disabled={disabled}
            onClick={() => {
              if (palette) return closeMenu();
              setSearch("");
              setBrowseApps(false);
              setPalette(true);
              setActive(0);
            }}
          >
            {palette ? browseApps ? <BackIcon /> : <CloseIcon /> : <AddIcon />}
          </PromptInputButton>
          <input
            ref={picker}
            type="file"
            accept={FILE_ACCEPT}
            multiple
            hidden
            onChange={(event) => {
              attach([...(event.currentTarget.files ?? [])]);
              event.currentTarget.value = "";
            }}
          />
        </PromptInputTools>
        <div className="flex items-center gap-1">
          {tools}
          <PromptInputSubmit
            // With text in the box, the button sends (and redirects); empty, it stops.
            status={working && !hasText && files.length === 0 ? status : "ready"}
            onStop={onStop}
            disabled={disabled || (!working && !hasText && files.length === 0)}
          />
        </div>
      </PromptInputFooter>
    </PromptInput>
  );
}
