"use client";

import arrowUp16 from "@carbon/icons/es/arrow--up/16.js";
import document16 from "@carbon/icons/es/document/16.js";
import pdf16 from "@carbon/icons/es/document--pdf/16.js";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "../dialog";
import close16 from "@carbon/icons/es/close/16.js";
import stopFilled16 from "@carbon/icons/es/stop--filled/16.js";
import { cn } from "../../lib/utils";
import {
  Children,
  Fragment,
  useState,
  type ComponentProps,
  type FormEvent,
  type HTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { BorderBeam } from "@comp/ui/components/border-beam";
import { carbonIcon } from "@comp/ui/components/icon";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from "@comp/ui/components/input-group";
import { Kbd, KbdGroup } from "@comp/ui/components/kbd";
import { Spinner } from "@comp/ui/components/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@comp/ui/components/tooltip";

const ArrowUpIcon = carbonIcon(arrowUp16);
const DocumentIcon = carbonIcon(document16);
const PdfIcon = carbonIcon(pdf16);
const CloseIcon = carbonIcon(close16);
const StopIcon = carbonIcon(stopFilled16);

/** Where a chat turn is. The same values as the AI SDK's `ChatStatus`, without depending on it. */
export type ChatStatus = "submitted" | "streaming" | "ready" | "error";

export interface PromptInputMessage {
  text: string;
}

export type PromptInputProps = Omit<HTMLAttributes<HTMLFormElement>, "onSubmit"> & {
  /**
   * Called with the composer's text. An uncontrolled textarea is cleared at once; a controlled one
   * (`value` on `PromptInputTextarea`) is the caller's to clear. Run the send through a mutation.
   */
  onSubmit: (message: PromptInputMessage, event: FormEvent<HTMLFormElement>) => void;
  /** Keep the border beam running, as while the agent replies. It always runs while the composer has focus. */
  beam?: boolean;
  /** The agent is thinking or working: the beam runs wider and pulses. */
  busy?: boolean;
  menu?: ReactNode;
};

/**
 * The chat composer: a form around an input group, wrapped in the house `BorderBeam`. The beam runs
 * while the composer has focus (or `beam` is set), so it stays calm at rest. Enter sends and
 * Shift+Enter adds a line (see `PromptInputTextarea`).
 */
function PromptInput({
  className,
  onSubmit,
  beam = false,
  busy = false,
  menu,
  children,
  ...props
}: PromptInputProps) {
  const [focused, setFocused] = useState(false);

  return (
    <form
      data-slot="prompt-input"
      className={cn("w-full", className)}
      onSubmit={(event) => {
        event.preventDefault();

        const form = event.currentTarget;
        const field = form.elements.namedItem("message");
        const text = field instanceof HTMLTextAreaElement ? field.value : "";

        // Clear before the caller runs, so text typed while the send is in flight is kept.
        form.reset();
        onSubmit({ text }, event);
      }}
      {...props}
    >
      {menu}
      <BorderBeam
        active={beam || busy || focused}
        busy={busy}
        onFocus={() => setFocused(true)}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
        }}
      >
        <InputGroup className="overflow-hidden rounded-xl bg-background">{children}</InputGroup>
      </BorderBeam>
    </form>
  );
}

export type PromptInputBodyProps = HTMLAttributes<HTMLDivElement>;

function PromptInputBody({ className, ...props }: PromptInputBodyProps) {
  return <div data-slot="prompt-input-body" className={cn("contents", className)} {...props} />;
}

export type PromptInputTextareaProps = ComponentProps<typeof InputGroupTextarea>;

/** Enter sends (unless the submit button is disabled or an IME is composing); Shift+Enter adds a line. */
function PromptInputTextarea({
  onKeyDown,
  className,
  placeholder = "What would you like to know?",
  ...props
}: PromptInputTextareaProps) {
  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    onKeyDown?.(event);

    if (event.defaultPrevented) return;

    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;

    event.preventDefault();

    const { form } = event.currentTarget;
    const submit = form?.querySelector<HTMLButtonElement>('button[type="submit"]');

    if (submit?.disabled) return;

    form?.requestSubmit();
  }

  return (
    <InputGroupTextarea
      data-slot="prompt-input-textarea"
      className={cn("field-sizing-content max-h-48 min-h-16 select-text", className)}
      name="message"
      onKeyDown={handleKeyDown}
      placeholder={placeholder}
      {...props}
    />
  );
}

export type PromptInputHeaderProps = Omit<ComponentProps<typeof InputGroupAddon>, "align">;

function PromptInputHeader({ className, ...props }: PromptInputHeaderProps) {
  return (
    <InputGroupAddon
      data-slot="prompt-input-header"
      align="block-end"
      className={cn("order-first flex-wrap gap-1", className)}
      {...props}
    />
  );
}

export interface PromptInputAttachment {
  readonly id: string;
  readonly name: string;
  readonly bytes: number;
  /** An image's preview; a document shows its name and type instead. */
  readonly src?: string | undefined;
}

export interface PromptInputAttachmentsProps {
  readonly attachments: readonly PromptInputAttachment[];
  readonly onRemove: (id: string) => void;
}

const extensionOf = (name: string) => /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toUpperCase() ?? "FILE";

/** Files attached to the message, above the text: image previews and document tiles. */
function PromptInputAttachments({ attachments, onRemove }: PromptInputAttachmentsProps) {
  if (attachments.length === 0) return null;

  return (
    <PromptInputHeader className="max-h-44 items-start justify-start gap-2 overflow-y-auto px-3 pt-3 select-none">
      {attachments.map((attachment) => {
        const ext = extensionOf(attachment.name);
        const Icon = ext === "PDF" ? PdfIcon : DocumentIcon;

        const size =
          attachment.bytes < 1024
            ? `${attachment.bytes} B`
            : attachment.bytes < 1024 * 1024
              ? `${Math.ceil(attachment.bytes / 1024)} KB`
              : `${(attachment.bytes / (1024 * 1024)).toFixed(1)} MB`;

        return (
          <div
            key={attachment.id}
            data-slot="prompt-input-attachment"
            title={attachment.name}
            className="group/attachment relative inline-flex max-w-full items-center gap-2 rounded-lg border bg-background"
          >
            {attachment.src ? (
              <Dialog>
                <DialogTrigger
                  aria-label={`Preview ${attachment.name}`}
                  className="overflow-hidden rounded-lg"
                >
                  <img
                    src={attachment.src}
                    alt={attachment.name}
                    className="size-16 object-cover"
                  />
                </DialogTrigger>
                <DialogContent className="sm:max-w-3xl">
                  <DialogTitle className="truncate pr-8">{attachment.name}</DialogTitle>
                  <img
                    src={attachment.src}
                    alt={attachment.name}
                    className="max-h-[70dvh] w-full object-contain"
                  />
                </DialogContent>
              </Dialog>
            ) : (
              <span className="inline-flex min-w-0 items-center gap-2 py-2 pr-7 pl-2.5">
                <Icon className="text-muted-foreground" />
                <span className="min-w-0 truncate text-sm font-medium text-foreground">
                  {attachment.name}
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">{size}</span>
              </span>
            )}
            <button
              type="button"
              aria-label={`Remove ${attachment.name}`}
              className="absolute right-1 top-1 inline-flex size-5 items-center justify-center rounded-full bg-background/90 text-muted-foreground hover:text-foreground focus-visible:opacity-100 pointer-fine:opacity-0 pointer-fine:group-hover/attachment:opacity-100"
              onClick={() => onRemove(attachment.id)}
            >
              <CloseIcon className="size-3" />
            </button>
          </div>
        );
      })}
    </PromptInputHeader>
  );
}

export interface PromptInputCommand {
  readonly name: string;
  readonly description: string;
}

export interface PromptInputCommandsProps {
  readonly commands: readonly PromptInputCommand[];
  /** The row ↑ and ↓ move to; Enter or Tab picks it. */
  readonly active: number;
  readonly onPick: (index: number) => void;
  readonly onActive: (index: number) => void;
}

const scrollWithinMenu = { block: "nearest", container: "nearest" } as const;

interface PromptInputMenuProps<Item> {
  readonly groupLabel?: (item: Item) => string;
  readonly label: string;
  readonly slot: string;
  readonly items: readonly Item[];
  readonly itemKey: (item: Item) => string;
  readonly renderItem: (item: Item) => ReactNode;
  readonly active: number;
  readonly onPick: (index: number) => void;
  readonly onActive: (index: number) => void;
}

/**
 * A list at the top of the composer that the composer's keys move through. The caret stays in
 * the text box: rows take no focus and a press doesn't blur the field.
 */
function PromptInputMenu<Item>({
  label,
  slot,
  items,
  itemKey,
  renderItem,
  groupLabel,
  active,
  onPick,
  onActive,
}: PromptInputMenuProps<Item>) {
  if (items.length === 0) return null;

  return (
    <PromptInputHeader className="p-1 select-none">
      <div
        aria-label={label}
        data-slot={slot}
        className="flex max-h-64 w-full flex-col overflow-y-auto"
      >
        {items.map((item, index) => (
          <Fragment key={itemKey(item)}>
            {groupLabel &&
              groupLabel(item) &&
              (index === 0 || groupLabel(item) !== groupLabel(items[index - 1]!)) && (
                <span className="px-3 pb-1 pt-2 text-xs text-muted-foreground">
                  {groupLabel(item)}
                </span>
              )}
            <button
              ref={(node) => {
                if (node && index === active) node.scrollIntoView(scrollWithinMenu);
              }}
              type="button"
              tabIndex={-1}
              aria-current={index === active || undefined}
              data-active={index === active || undefined}
              className="flex min-w-0 items-baseline gap-3 rounded-md px-3 py-1.5 text-left text-sm data-active:bg-muted"
              onMouseDown={(event) => event.preventDefault()}
              onMouseMove={() => onActive(index)}
              onClick={() => onPick(index)}
            >
              {renderItem(item)}
            </button>
          </Fragment>
        ))}
      </div>
    </PromptInputHeader>
  );
}

/**
 * The `/` commands matching what is typed, as in T3 Code: one row each, the name then what it
 * does. It sits at the top of the composer; the composer's keys move through it.
 */
function PromptInputCommands({ commands, active, onPick, onActive }: PromptInputCommandsProps) {
  return (
    <PromptInputMenu
      label="Commands"
      slot="prompt-input-commands"
      items={commands}
      itemKey={(command) => command.name}
      renderItem={(command) => (
        <>
          <span className="shrink-0 font-medium text-foreground">/{command.name}</span>
          <span className="min-w-0 truncate text-muted-foreground">{command.description}</span>
        </>
      )}
      active={active}
      onPick={onPick}
      onActive={onActive}
    />
  );
}

export interface PromptInputEmojiItem {
  readonly glyph: string;
  /** The shortcode that matched, without colons. */
  readonly name: string;
  /** Where the typed query sits in `name`, drawn in the strong weight. */
  readonly from: number;
  readonly to: number;
}

export interface PromptInputEmojiProps {
  readonly emoji: readonly PromptInputEmojiItem[];
  /** The row ↑ and ↓ move to; Enter or Tab picks it. */
  readonly active: number;
  readonly onPick: (index: number) => void;
  readonly onActive: (index: number) => void;
}

/** Emoji for the `:name` being typed, as in Glass: one row per glyph, the typed part in bold. */
function PromptInputEmoji({ emoji, active, onPick, onActive }: PromptInputEmojiProps) {
  return (
    <PromptInputMenu
      label="Emoji"
      slot="prompt-input-emoji"
      items={emoji}
      itemKey={(item) => item.glyph}
      renderItem={(item) => (
        <>
          <span className="w-5 shrink-0 text-center text-base leading-none">{item.glyph}</span>
          <span className="min-w-0 truncate text-muted-foreground">
            :{item.name.slice(0, item.from)}
            <span className="font-medium text-foreground">
              {item.name.slice(item.from, item.to)}
            </span>
            {item.name.slice(item.to)}:
          </span>
        </>
      )}
      active={active}
      onPick={onPick}
      onActive={onActive}
    />
  );
}

export type PromptInputFooterProps = Omit<ComponentProps<typeof InputGroupAddon>, "align">;

/** The row under the textarea: tools on the left, submit on the right. */
function PromptInputFooter({ className, ...props }: PromptInputFooterProps) {
  return (
    <InputGroupAddon
      data-slot="prompt-input-footer"
      align="block-end"
      className={cn("justify-between gap-1", className)}
      {...props}
    />
  );
}

/** The older AI Elements name for `PromptInputFooter`. */
const PromptInputToolbar = PromptInputFooter;

export type PromptInputToolsProps = HTMLAttributes<HTMLDivElement>;

function PromptInputTools({ className, ...props }: PromptInputToolsProps) {
  return (
    <div
      data-slot="prompt-input-tools"
      className={cn("flex min-w-0 items-center gap-1", className)}
      {...props}
    />
  );
}

export type PromptInputButtonProps = ComponentProps<typeof InputGroupButton> & {
  /** The control's name, shown in a tooltip. */
  tooltip?: ReactNode;
  /** Key caps for the control's hotkey, such as `["⌘", "K"]`. Hints live in the tooltip, never in the label. */
  tooltipKeys?: readonly string[];
  tooltipSide?: ComponentProps<typeof TooltipContent>["side"];
};

function PromptInputButton({
  variant = "ghost",
  className,
  size,
  tooltip,
  tooltipKeys,
  tooltipSide = "top",
  ...props
}: PromptInputButtonProps) {
  const button = (
    <InputGroupButton
      className={className}
      size={size ?? (Children.count(props.children) > 1 ? "sm" : "icon-sm")}
      type="button"
      variant={variant}
      {...props}
    />
  );

  if (!tooltip) return button;

  return (
    <Tooltip>
      <TooltipTrigger render={button} />
      <TooltipContent side={tooltipSide}>
        {tooltip}
        {tooltipKeys && tooltipKeys.length > 0 && (
          <KbdGroup>
            {tooltipKeys.map((key) => (
              <Kbd key={key}>{key}</Kbd>
            ))}
          </KbdGroup>
        )}
      </TooltipContent>
    </Tooltip>
  );
}

export type PromptInputSubmitProps = ComponentProps<typeof InputGroupButton> & {
  status?: ChatStatus;
  /** Called instead of submitting while the turn is in flight. */
  onStop?: () => void;
};

/**
 * Sends the message; while a turn is in flight it becomes Stop (when `onStop` is given). The icon
 * swaps without animation: the action is often keyboard-initiated (Enter).
 */
function PromptInputSubmit({
  className,
  variant = "default",
  size = "icon-sm",
  status,
  onStop,
  onClick,
  children,
  ...props
}: PromptInputSubmitProps) {
  const isGenerating = status === "submitted" || status === "streaming";
  const stops = isGenerating && onStop !== undefined;
  let icon = <ArrowUpIcon className="size-4" />;

  if (status === "submitted") icon = <Spinner />;
  else if (status === "streaming") icon = <StopIcon className="size-4" />;
  else if (status === "error") icon = <CloseIcon className="size-4" />;

  return (
    <InputGroupButton
      data-slot="prompt-input-submit"
      aria-label={stops ? "Stop" : "Send"}
      aria-busy={status === "submitted" || undefined}
      className={className}
      onClick={(event) => {
        if (isGenerating && onStop) {
          event.preventDefault();
          onStop();

          return;
        }

        onClick?.(event);
      }}
      size={size}
      type={stops ? "button" : "submit"}
      variant={variant}
      {...props}
    >
      {children ?? icon}
    </InputGroupButton>
  );
}

export {
  PromptInput,
  PromptInputBody,
  PromptInputButton,
  PromptInputCommands,
  PromptInputMenu,
  PromptInputEmoji,
  PromptInputFooter,
  PromptInputAttachments,
  PromptInputHeader,
  PromptInputSubmit,
  PromptInputTextarea,
  PromptInputToolbar,
  PromptInputTools,
};
