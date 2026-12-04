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
import { recommendations } from "../../lib/chat-api.ts";

import attachment from "@carbon/icons/es/attachment/16.js";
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

const AttachmentIcon = carbonIcon(attachment);

const AddIcon = carbonIcon(add);

const NO_CONNECTIONS: readonly string[] = [];

const NO_COMMANDS: readonly SlashCommand[] = [];

export interface ComposerProps {
  readonly connections?: readonly string[];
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
  const [search, setSearch] = useState("");
  const [palette, setPalette] = useState(false);
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState(true);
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

  const suggest =
    focused &&
    atEnd &&
    !working &&
    !disabled &&
    !dismissed &&
    !palette &&
    prefix.length >= 2 &&
    value.length <= 256 &&
    !/[\r\n]/.test(value) &&
    !/^[:/]/.test(prefix);

  const ranked = useQuery({
    ...recommendations(draftKey, chatId ?? null, intent, subject),
    enabled: suggest && !!intent && intent === value.trim(),
  });

  const presets = initial.data ?? composerPrompts(subject);
  const completions = suggest ? localComposerPrompts(presets, value, !!framework) : [];

  const semantic = intent === value.trim() ? ranked.data?.[0] : undefined;

  const prompts = suggest
    ? [
        ...new Set([
          ...(semantic && semantic.toLowerCase() !== prefix ? [semantic] : []),
          ...completions,
        ]),
      ].slice(0, 3)
    : [];

  const [files, setFiles] = useState<readonly Attachment[]>([]);
  const picker = useRef<HTMLInputElement>(null);

  // The `/` menu: open while only `/name` is typed, until Escape or a pick.
  const [query, setQuery] = useState<string | null>(null);
  const [rowIndex, setRowIndex] = useState(0);
  const [selectedPrompt, selectPrompt] = useState<string>();

  const active =
    selectedPrompt && prompts.includes(selectedPrompt) ? prompts.indexOf(selectedPrompt) : rowIndex;

  const setActive = (index: number) => {
    setRowIndex(index);
    selectPrompt(palette ? undefined : prompts[index]);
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

  const actions = palette
    ? [
        ...(showUpload && "upload a file".includes(search.toLowerCase()) ? ["Upload a file"] : []),
        ...presets.filter((prompt) => prompt.toLowerCase().includes(search.toLowerCase())),
        ...matches.map((command) => command.name),
        ...connections
          .filter((key) => key.includes(search.toLowerCase()))
          .map((key) => `Use ${key}`),
      ]
    : [];

  const rows = palette ? actions.length : emoji.length || matches.length || prompts.length;
  const menuOpen = rows > 0;
  const [editorContent] = useState(() => draftDocument(initialValue));

  const editor = useEditor(
    {
      extensions: [Document, Paragraph, Text, HardBreak, UndoRedo],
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
        setQuery(slashQuery(text));
        setRowIndex(0);
        selectPrompt(undefined);
        setDismissed(false);

        if (text.includes(":") && !catalog) void loadEmoji().then(setCatalog, () => {});
        const sel = instance.state.selection;
        setEmojiAt(sel.empty ? emojiQuery(text, sel.from - 1) : null);
        clearTimeout(timer.current);

        if (
          !working &&
          !palette &&
          text.trim().length >= 4 &&
          text.length <= 256 &&
          !/[\r\n]/.test(text) &&
          !/^[:/]/.test(text.trim())
        )
          timer.current = setTimeout(() => setIntent(text.trim()), 150);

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
    setDismissed(true);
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

    if (accepted.length > 0) setFiles((held) => [...held, ...accepted.map(toAttachment)]);
  };

  // A pasted screenshot is attached; pasted text goes in the box as usual.
  const onPaste = (event: ClipboardEvent<HTMLDivElement>) => {
    const pasted = [...event.clipboardData.files];

    const text = event.clipboardData.getData("text/plain").replace(/\r\n?/g, "\n");

    if (!text && !pasted.length) return;

    event.preventDefault();

    if (text) editor?.commands.insertContent(inlineText(text));

    if (pasted.length) attach(pasted);
  };

  const onDrop = (event: DragEvent<HTMLFormElement>) => {
    const dropped = [...event.dataTransfer.files];

    if (dropped.length === 0) return;

    event.preventDefault();
    attach(dropped);
  };

  const pickAction = (action: string | undefined) => {
    setPalette(false);
    editor?.commands.focus();

    if (action === "Upload a file") picker.current?.click();
    else if (action && presets.includes(action))
      setText(value.trim() ? `${value}\n${action}` : action);
    else if (action?.startsWith("Use ") && connections.includes(action.slice(4)))
      setText(value ? `${value} (using ${action.slice(4)})` : `${action} to `);
    else pick(commands.find((cmd) => cmd.name === action));
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;

    if (event.shiftKey && event.key === "Tab") return;

    if (palette && event.key === "Escape") {
      event.preventDefault();
      setPalette(false);
      editor?.commands.focus();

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
          (event.key === "Tab" && (prefix || palette || selectedPrompt)))
      ) {
        event.preventDefault();

        const index = Math.min(active, rows - 1);

        if (palette) pickAction(actions[index]);
        else if (!emoji.length && !matches.length && prompts[index]) setText(prompts[index]);
        else if (emoji.length > 0) pickEmoji(emoji[index]);
        else pick(matches[index]);

        return;
      }

      if (event.key === "Escape") {
        event.preventDefault();
        setQuery(null);
        setDismissed(true);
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
        palette || (!emoji.length && !matches.length && prompts.length > 0) ? (
          <PromptInputMenu
            label={palette ? "Add to message" : "Suggested prompts"}
            slot={palette ? "composer-actions" : "composer-options"}
            items={palette ? actions : prompts}
            itemKey={(p) => p}
            renderItem={(p) => p}
            active={active}
            onActive={setActive}
            onPick={(i) => {
              if (palette) pickAction(actions[i]);
              else if (prompts[i]) setText(prompts[i]);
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
        onSend(withArtifact(message, artifact?.attached ?? artifact?.active ?? null), files);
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
              placeholder="Type to search…"
              className="composer-search"
              ref={focusSearch}
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setActive(0);
              }}
            />
          )}
          <div hidden={palette}>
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
          {showUpload && (
            <PromptInputButton
              tooltip="Upload a file"
              aria-label="Upload a file"
              disabled={disabled}
              onClick={() => picker.current?.click()}
            >
              <AttachmentIcon /> Upload a file
            </PromptInputButton>
          )}
          <PromptInputButton
            tooltip="Add to message"
            aria-label="Add to message"
            disabled={disabled}
            onClick={() => {
              setSearch("");
              setPalette(!palette);
              setActive(0);

              if (palette) editor?.commands.focus();
            }}
          >
            {palette ? <CloseIcon /> : <AddIcon />}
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
