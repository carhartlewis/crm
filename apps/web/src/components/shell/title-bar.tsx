import chevronLeft from "@carbon/icons/es/chevron--left/16.js";
import chevronRight from "@carbon/icons/es/chevron--right/16.js";
import search from "@carbon/icons/es/search/16.js";
import { Button } from "@comp/ui/components/button";
import { carbonIcon } from "@comp/ui/components/icon";
import { useRouter } from "@tanstack/react-router";
import { shortcuts } from "../../lib/shortcuts.ts";
import { HotkeyTooltip } from "../hotkey-tooltip.tsx";

const ChevronLeftIcon = carbonIcon(chevronLeft);
const ChevronRightIcon = carbonIcon(chevronRight);
const SearchIcon = carbonIcon(search);

export interface TitleBarControlsProps {
  readonly onSearch: () => void;
  readonly onSearchIntent: () => void;
}

/** Opens ⌘K. In the title-bar controls, or alone on the icon rail in a narrow window. */
export function SearchButton({
  onSearch,
  onSearchIntent,
  named = false,
}: TitleBarControlsProps & {
  /** On the rail it is an icon among icons: name it in its tooltip. */
  readonly named?: boolean;
}) {
  return (
    <HotkeyTooltip shortcut={shortcuts.palette} label={named ? "Search" : undefined}>
      <Button
        variant="ghost"
        size="icon-sm"
        className="app-region-no-drag"
        aria-label="Search"
        onClick={onSearch}
        onPointerEnter={onSearchIntent}
      >
        <SearchIcon />
      </Button>
    </HotkeyTooltip>
  );
}

/**
 * Search, back and forward: in the wide sidebar's top row, or leading the page header beside the
 * icon rail and at phone widths. In a narrow window the rail holds search alone; back and forward
 * stay on ⌘[ and ⌘].
 */
export function TitleBarControls({ onSearch, onSearchIntent }: TitleBarControlsProps) {
  const router = useRouter();

  return (
    <div className="app-region-no-drag flex items-center gap-0.5">
      <SearchButton onSearch={onSearch} onSearchIntent={onSearchIntent} />
      <HotkeyTooltip shortcut={shortcuts.back}>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Back"
          onClick={() => router.history.back()}
        >
          <ChevronLeftIcon />
        </Button>
      </HotkeyTooltip>
      <HotkeyTooltip shortcut={shortcuts.forward}>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Forward"
          onClick={() => router.history.forward()}
        >
          <ChevronRightIcon />
        </Button>
      </HotkeyTooltip>
    </div>
  );
}
