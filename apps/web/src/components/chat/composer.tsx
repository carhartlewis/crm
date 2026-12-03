import attachment from "@carbon/icons/es/attachment/16.js";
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
  PromptInputTextarea,
  PromptInputTools,
} from "@comp/ui/components/ai-elements/prompt-input";
import { carbonIcon } from "@comp/ui/components/icon";
import {
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useCallback,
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
  sameEmojiQuery,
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

const CloseIcon = carbonIcon(close);

const AttachIcon = carbonIcon(attachment);

const NO_COMMANDS: readonly SlashCommand[] = [];

export interface ComposerProps {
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
  readonly fieldRef?: RefObject<HTMLTextAreaElement | null>;
  /** What `/` offers. A sent message that names one runs it instead of sending. */
  readonly commands?: readonly SlashCommand[];
  /** The empty field's hint while the agent is idle. */
  readonly placeholder?: string;
}

/**
 * Focuses the field once, as it mounts, without scrolling the page: you open a chat to type, as
 * in desktop chat apps. Not on touch screens, where focus raises the keyboard over the chat.
 */
function focusField(field: HTMLTextAreaElement | null) {
  if (field && matchMedia("(pointer: fine)").matches) field.focus({ preventScroll: true });
}

/**
 * The chat composer: AI Elements' prompt input in the border beam. Enter sends, also while the
 * agent works (the chat decides whether that redirects the reply or waits for it), and Escape
 * stops the turn. The button is Stop while the box is empty and Send once there's text. Files
 * come in by paste, drop or the attach button and upload when the message is sent.
 */
export function Composer({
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
  const field = useRef<HTMLTextAreaElement | null>(null);

  const setField = useCallback(
    (element: HTMLTextAreaElement | null) => {
      field.current = element;

      if (fieldRef) fieldRef.current = element;

      if (focusOnMount) focusField(element);
    },
    [fieldRef, focusOnMount],
  );

  const working = status === "streaming" || status === "submitted";
  const [hasText, setHasText] = useState(false);
  const [files, setFiles] = useState<readonly Attachment[]>([]);
  const picker = useRef<HTMLInputElement>(null);

  // The `/` menu: open while only `/name` is typed, until Escape or a pick.
  const [query, setQuery] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const matches = query === null ? [] : matchCommands(query, commands);

  // The `:` emoji menu: open while a `:name` ends at the caret, until Escape or a pick.
  const [emojiAt, setEmojiAt] = useState<EmojiQuery | null>(null);
  const [catalog, setCatalog] = useState(loadedEmoji);
  const emoji = emojiAt && catalog ? matchEmoji(emojiAt.query, catalog) : [];
  const rows = emoji.length > 0 ? emoji.length : matches.length;
  const menuOpen = rows > 0;

  // Follows the caret, as typing, clicks and arrow keys move it.
  const trackEmoji = (box: HTMLTextAreaElement) => {
    // The catalog starts loading on the first colon, so it's there by the second letter.
    if (!catalog && box.value.includes(":")) loadEmoji().then(setCatalog, () => {});

    const next =
      box.selectionStart === box.selectionEnd ? emojiQuery(box.value, box.selectionStart) : null;

    if (sameEmojiQuery(next, emojiAt)) return;

    setActive(0);
    setEmojiAt(next);
  };

  const setText = (text: string) => {
    const box = field.current;

    if (!box) return;

    box.value = text;
    setHasText(text.trim() !== "");
    setQuery(null);
    setEmojiAt(null);
    box.focus();
    box.setSelectionRange(text.length, text.length);
  };

  const pickEmoji = (match: EmojiMatch | undefined) => {
    const box = field.current;

    if (!box || !emojiAt || !match) return;

    const inserted = emojiInsertion(box.value, emojiAt, match.glyph);

    box.focus();
    box.setSelectionRange(emojiAt.start, emojiAt.end);

    // insertText keeps the swap in the field's undo history; setRangeText is the fallback.
    if (!document.execCommand("insertText", false, inserted))
      box.setRangeText(inserted, emojiAt.start, emojiAt.end, "end");

    setEmojiAt(null);
    setHasText(box.value.trim() !== "");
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
  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const pasted = [...event.clipboardData.files];

    if (pasted.length === 0) return;

    event.preventDefault();
    attach(pasted);
  };

  const onDrop = (event: DragEvent<HTMLFormElement>) => {
    const dropped = [...event.dataTransfer.files];

    if (dropped.length === 0) return;

    event.preventDefault();
    attach(dropped);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (menuOpen && !event.nativeEvent.isComposing) {
      const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];

      if (step !== undefined) {
        event.preventDefault();
        setActive((Math.min(active, rows - 1) + step + rows) % rows);

        return;
      }

      if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab") {
        event.preventDefault();

        const index = Math.min(active, rows - 1);

        if (emoji.length > 0) pickEmoji(emoji[index]);
        else pick(matches[index]);

        return;
      }

      if (event.key === "Escape") {
        event.preventDefault();
        setQuery(null);
        setEmojiAt(null);

        return;
      }
    }

    if (event.key === "Escape" && working && onStop) {
      event.preventDefault();
      onStop();
    }
  };

  return (
    <PromptInput
      // The beam runs always on the chat composer, focused or not.
      beam
      onSubmit={({ text }) => {
        const message = text.trim();

        if (!message && files.length === 0) return;

        setHasText(false);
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
      {emoji.length > 0 ? (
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
      )}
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
        <PromptInputTextarea
          name="message"
          placeholder={working ? "Add to this, or ask something else" : placeholder}
          aria-label="Message"
          aria-expanded={menuOpen}
          aria-autocomplete="list"
          ref={setField}
          disabled={disabled}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          onSelect={(event) => trackEmoji(event.currentTarget)}
          onInput={(event) => {
            const { value } = event.currentTarget;
            const next = slashQuery(value);

            setHasText(value.trim() !== "");

            if (next !== query) setActive(0);

            setQuery(next);
            trackEmoji(event.currentTarget);
            onTypingStart?.();
          }}
        />
      </PromptInputBody>
      <PromptInputFooter>
        <PromptInputTools>
          <PromptInputButton
            tooltip="Attach files"
            aria-label="Attach files"
            disabled={disabled}
            onClick={() => picker.current?.click()}
          >
            <AttachIcon />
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
            disabled={disabled}
          />
        </div>
      </PromptInputFooter>
    </PromptInput>
  );
}
