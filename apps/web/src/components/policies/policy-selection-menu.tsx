"use client";

import { Popover } from "@base-ui/react/popover";
import { Toolbar } from "@base-ui/react/toolbar";
import {
  activeEditor$,
  addComposerChild$,
  applyFormat$,
  applyListType$,
  type BlockType,
  Cell,
  convertSelectionToNode$,
  createRootEditorSubscription$,
  currentBlockType$,
  currentFormat$,
  currentListType$,
  currentSelection$,
  editorInTable$,
  inFocus$,
  IS_BOLD,
  IS_ITALIC,
  IS_UNDERLINE,
  lexical,
  linkDialogState$,
  openLinkEditDialog$,
  readOnly$,
  realmPlugin,
  useCellValues,
  usePublisher,
} from "@mdxeditor/editor";
import BoldIcon from "@carbon/icons/es/text--bold/16.js";
import ChevronDownIcon from "@carbon/icons/es/chevron--down/16.js";
import ItalicIcon from "@carbon/icons/es/text--italic/16.js";
import LinkIcon from "@carbon/icons/es/link/16.js";
import ListIcon from "@carbon/icons/es/list--bulleted/16.js";
import UnderlineIcon from "@carbon/icons/es/text--underline/16.js";
import { createContext, useContext, useRef, useState } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@comp/ui/components/dropdown-menu";
import { Icon, type CarbonIconDescriptor } from "@comp/ui/components/icon";
import { Button, buttonVariants } from "@comp/ui/components/button";

// The policy editor's formatting tools, in a small menu above the selected
// text: text style, bold, italic, underline, link and bulleted list, then
// the app's own actions on the selection, such as Ask Comp AI. It shows
// while text is selected and the editor (or the menu) has focus, and never
// in read-only mode. Escape hides it until the selection changes; Alt+F10
// moves focus into it, and the arrow keys move between its buttons.

/** The selected text, as an action receives it. */
export interface EditorSelection {
  /** The selected text, without formatting. */
  text: string;
  /** Up to 200 characters of the text before it, as the page shows it. */
  prefix: string;
  /** Up to 200 characters of the text after it. */
  suffix: string;
  /** Where it was on screen, in viewport pixels, when the action ran. */
  rect: { top: number; left: number; width: number; height: number } | null;
}

/** An action on the selected text, after the formatting tools, such as Ask Comp AI. */
export interface SelectionAction {
  label: string;
  icon: CarbonIconDescriptor;
  /** Runs with the selection; the menu closes first. */
  onSelect: (selection: EditorSelection) => void;
}

/** The actions LiveMarkdownEditor was given; the menu reads them here. */
export const SelectionActions = createContext<readonly SelectionAction[]>([]);

/** How much text around the selection an action receives. */
const CONTEXT = 200;

/** The selection Escape (or a press outside) hid the menu for. */
const dismissed$ = Cell<string | null>(null);

/** The menu's element, for Alt+F10. */
const menu$ = Cell<HTMLElement | null>(null);

type RangeSelection = lexical.RangeSelection;

function keyOf(selection: RangeSelection): string {
  const { anchor, focus } = selection;

  return `${anchor.key}:${anchor.offset}:${focus.key}:${focus.offset}`;
}

/** MDXEditor plugin: the menu, and its keys in the text. */
export const selectionMenuPlugin = realmPlugin({
  init(realm) {
    realm.pubIn({
      [addComposerChild$]: SelectionMenu,
      [createRootEditorSubscription$]: [
        // Escape hides the menu for one selection: once it collapses or
        // moves, selecting the same text again opens the menu again. Lexical
        // may reuse the selection object, so this listens to Lexical itself.
        // The page's selection collapsing clears it too: Lexical skips
        // selection changes while the text has no focus, such as after Escape.
        (editor: lexical.LexicalEditor) => {
          const onChange = () => {
            if (realm.getValue(dismissed$) === null) return;

            const native = window.getSelection();
            const root = editor.getRootElement();

            if (!native || native.isCollapsed || !root?.contains(native.anchorNode))
              realm.pub(dismissed$, null);
          };

          document.addEventListener("selectionchange", onChange);

          return () => document.removeEventListener("selectionchange", onChange);
        },
        (editor: lexical.LexicalEditor) =>
          editor.registerCommand(
            lexical.SELECTION_CHANGE_COMMAND,
            () => {
              const dismissed = realm.getValue(dismissed$);

              if (dismissed === null) return false;

              const selection = lexical.$getSelection();

              if (
                !lexical.$isRangeSelection(selection) ||
                selection.isCollapsed() ||
                keyOf(selection) !== dismissed
              )
                realm.pub(dismissed$, null);

              return false;
            },
            lexical.COMMAND_PRIORITY_LOW,
          ),
        (editor: lexical.LexicalEditor) =>
          editor.registerCommand(
            lexical.KEY_DOWN_COMMAND,
            (event: KeyboardEvent) => {
              const selection = realm.getValue(currentSelection$);

              if (!selection || selection.isCollapsed()) return false;

              if (event.key === "Escape") {
                realm.pub(dismissed$, keyOf(selection));

                return false;
              }

              if (event.altKey && event.key === "F10") {
                const first = realm
                  .getValue(menu$)
                  ?.querySelector<HTMLElement>("button:not(:disabled)");

                if (!first) return false;

                event.preventDefault();
                first.focus();

                return true;
              }

              return false;
            },
            lexical.COMMAND_PRIORITY_LOW,
          ),
      ],
    });
  },
});

/**
 * A new, empty block of the chosen style, for MDXEditor to move the
 * selected lines into. Built from the node classes the editor registered,
 * so a heading or quote needs no package of its own.
 */
function blockOf(style: BlockType): lexical.ElementNode {
  const base = {
    children: [],
    direction: null,
    format: "",
    indent: 0,
    version: 1,
  };

  const heading = { ...base, type: "heading", tag: style };
  const quote = { ...base, type: "quote" };

  const node =
    style === "h2" || style === "h3"
      ? lexical.$parseSerializedNode(heading)
      : style === "quote"
        ? lexical.$parseSerializedNode(quote)
        : null;

  return node && lexical.$isElementNode(node) ? node : lexical.$createParagraphNode();
}

/** The selection as an action receives it, read from the editor and the page. */
function readSelection(editor: lexical.LexicalEditor): EditorSelection | null {
  const text = editor.getEditorState().read(() => {
    const selection = lexical.$getSelection();

    return lexical.$isRangeSelection(selection) ? selection.getTextContent() : "";
  });

  if (text.trim() === "") return null;

  const root = editor.getRootElement();
  const native = window.getSelection();

  if (!root || !native || native.rangeCount === 0 || !root.contains(native.anchorNode))
    return { text, prefix: "", suffix: "", rect: null };

  const range = native.getRangeAt(0);
  const before = document.createRange();
  const after = document.createRange();

  before.selectNodeContents(root);
  before.setEnd(range.startContainer, range.startOffset);
  after.selectNodeContents(root);
  after.setStart(range.endContainer, range.endOffset);

  const { top, left, width, height } = range.getBoundingClientRect();

  return {
    text,
    prefix: before.toString().slice(-CONTEXT),
    suffix: after.toString().slice(0, CONTEXT),
    rect: { top, left, width, height },
  };
}

const BUTTON = buttonVariants({ variant: "ghost", size: "icon-sm" });
const TEXT_BUTTON = buttonVariants({ variant: "ghost", size: "sm" });
const SEPARATOR = "h-4 w-px shrink-0 bg-border";

function SelectionMenu() {
  const actions = useContext(SelectionActions);

  const [
    selection,
    editorFocused,
    readOnly,
    dismissed,
    link,
    editor,
    blockType,
    format,
    listType,
    inTable,
  ] = useCellValues(
    currentSelection$,
    inFocus$,
    readOnly$,
    dismissed$,
    linkDialogState$,
    activeEditor$,
    currentBlockType$,
    currentFormat$,
    currentListType$,
    editorInTable$,
  );

  const setMenu = usePublisher(menu$);
  const dismiss = usePublisher(dismissed$);
  const applyFormat = usePublisher(applyFormat$);
  const convertSelection = usePublisher(convertSelectionToNode$);
  const applyListType = usePublisher(applyListType$);
  const openLink = usePublisher(openLinkEditDialog$);

  // Focus inside the menu, or in its text style list, keeps it open while
  // the text itself has lost focus.
  const [menuFocused, setMenuFocused] = useState(false);
  const [styleOpen, setStyleOpen] = useState(false);

  // Where the selection last was, for when the page's selection has moved
  // into the menu.
  const lastRect = useRef<DOMRect | null>(null);

  const open =
    !readOnly &&
    selection !== null &&
    !selection.isCollapsed() &&
    keyOf(selection) !== dismissed &&
    link.type !== "edit" &&
    (editorFocused || menuFocused || styleOpen);

  const close = (backToText: boolean) => {
    if (selection) dismiss(keyOf(selection));
    setMenuFocused(false);

    if (backToText) editor?.focus();
  };

  const anchor = () => {
    const root = editor?.getRootElement() ?? null;

    return {
      contextElement: root ?? undefined,
      getBoundingClientRect: () => {
        const native = window.getSelection();

        if (
          root &&
          native &&
          native.rangeCount > 0 &&
          !native.isCollapsed &&
          root.contains(native.anchorNode)
        )
          lastRect.current = native.getRangeAt(0).getBoundingClientRect();

        return lastRect.current ?? root?.getBoundingClientRect() ?? new DOMRect();
      },
    };
  };

  const styles: readonly { value: BlockType; label: string }[] = [
    { value: "paragraph", label: "Normal text" },
    { value: "h2", label: "Heading" },
    { value: "h3", label: "Subheading" },
    { value: "quote", label: "Quote" },
  ];

  const styleName =
    blockType === "h2"
      ? "Heading"
      : blockType === "h3"
        ? "Subheading"
        : blockType === "quote"
          ? "Quote"
          : "Text";

  const marks = [
    { format: "bold", bit: IS_BOLD, icon: BoldIcon, label: "Bold" },
    {
      format: "italic",
      bit: IS_ITALIC,
      icon: ItalicIcon,
      label: "Italic",
    },
    {
      format: "underline",
      bit: IS_UNDERLINE,
      icon: UnderlineIcon,
      label: "Underline",
    },
  ] as const;

  const bulleted = listType === "bullet";

  return (
    <Popover.Root
      onOpenChange={(next, details) => {
        if (!next) close(details.reason === "escape-key");
      }}
      open={open}
    >
      <Popover.Portal>
        <Popover.Positioner
          anchor={anchor}
          className="isolate z-50"
          collisionPadding={8}
          side="top"
          sideOffset={8}
        >
          <Popover.Popup
            aria-label={"Formatting"}
            className="rounded-lg bg-popover text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-none"
            data-slot="markdown-editor-selection-menu"
            finalFocus={false}
            initialFocus={false}
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) setMenuFocused(false);
            }}
            onFocus={() => setMenuFocused(true)}
            // A press keeps the focus, and the selection, in the text.
            onMouseDown={(event) => event.preventDefault()}
            ref={setMenu}
          >
            <Toolbar.Root
              aria-label={"Formatting"}
              className="flex h-9.5 items-center gap-0.5 p-0.75"
            >
              <DropdownMenu onOpenChange={setStyleOpen} open={styleOpen}>
                <Toolbar.Button
                  disabled={inTable}
                  render={<DropdownMenuTrigger render={<Button size="sm" variant="ghost" />} />}
                >
                  {styleName}
                  <Icon icon={ChevronDownIcon} />
                </Toolbar.Button>
                <DropdownMenuContent align="start" finalFocus={false}>
                  <DropdownMenuRadioGroup
                    onValueChange={(value: BlockType) => convertSelection(() => blockOf(value))}
                    value={blockType === "" ? "paragraph" : blockType}
                  >
                    {styles.map((style) => (
                      <DropdownMenuRadioItem key={style.value} value={style.value}>
                        {style.label}
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
              <Toolbar.Separator className={SEPARATOR} />
              {marks.map((mark) => (
                <Toolbar.Button
                  aria-label={mark.label}
                  aria-pressed={(format & mark.bit) !== 0}
                  className={BUTTON}
                  key={mark.format}
                  onClick={() => applyFormat(mark.format)}
                >
                  <Icon icon={mark.icon} />
                </Toolbar.Button>
              ))}
              <Toolbar.Button aria-label={"Link"} className={BUTTON} onClick={() => openLink()}>
                <Icon icon={LinkIcon} />
              </Toolbar.Button>
              <Toolbar.Button
                aria-label={"Bulleted list"}
                aria-pressed={bulleted}
                className={BUTTON}
                disabled={inTable}
                onClick={() => applyListType(bulleted ? "" : "bullet")}
              >
                <Icon icon={ListIcon} />
              </Toolbar.Button>
              {actions.length > 0 ? (
                <>
                  <Toolbar.Separator className={SEPARATOR} />
                  {actions.map((action) => (
                    <Toolbar.Button
                      className={TEXT_BUTTON}
                      key={action.label}
                      onClick={() => {
                        const picked = editor ? readSelection(editor) : null;

                        close(false);

                        if (picked) action.onSelect(picked);
                      }}
                    >
                      <Icon icon={action.icon} />
                      {action.label}
                    </Toolbar.Button>
                  ))}
                </>
              ) : null}
            </Toolbar.Root>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
