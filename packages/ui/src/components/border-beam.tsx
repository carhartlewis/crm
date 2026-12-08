import { BorderBeam as Beam, type BorderBeamProps } from "border-beam";
import { useTheme } from "@comp/ui/components/theme-provider";

export type HouseBorderBeamProps = BorderBeamProps & {
  /**
   * The work behind the surface is running, as while the agent replies: the beam's stroke grows
   * by 1.25px, its glow widens, and every layer pulses. Pair it with `active`.
   */
  busy?: boolean;
};

export type { BorderBeamProps };

/**
 * The busy beam, appended to the library's stylesheet (`{id}` is the instance). `[data-busy]` makes
 * each rule outrank the library's own (`[data-beam][data-active]`). With static colors
 * the layers run no animation of their own, so each pulses through the opacity factor it already
 * multiplies in. Under reduced motion the stroke still grows, and nothing pulses.
 */
const BUSY_CSS = `
@property --beam-pulse {
  syntax: "<number>";
  inherits: false;
  initial-value: 1;
}

[data-beam="{id}"][data-busy]::after,
[data-beam="{id}"][data-busy] [data-beam-bloom] {
  padding: 2.25px;
}

[data-beam="{id}"][data-busy]::after {
  --beam-stroke-opacity: var(--beam-pulse);
}

[data-beam="{id}"][data-busy]::before {
  --beam-inner-opacity: var(--beam-pulse);
}

[data-beam="{id}"][data-busy] [data-beam-bloom] {
  --beam-bloom-opacity: var(--beam-pulse);
}

@keyframes beam-busy-pulse-{id} {
  50% {
    --beam-pulse: 0.55;
  }
}

@media (prefers-reduced-motion: no-preference) {
  [data-beam="{id}"][data-busy]::after,
  [data-beam="{id}"][data-busy]::before,
  [data-beam="{id}"][data-busy] [data-beam-bloom] {
    animation: beam-busy-pulse-{id} 1.6s cubic-bezier(0.45, 0, 0.55, 1) infinite;
  }
}
`;

/**
 * The house border beam: monochrome, quiet, and following the app theme. Wrap a surface in it;
 * the beam reads the child's border radius. Honors `prefers-reduced-motion` (the library stops
 * the animation). `busy` widens it and makes it pulse while work runs. Use this, never
 * `border-beam` directly.
 */
function BorderBeam({ theme, busy = false, css, glowSize, ...props }: HouseBorderBeamProps) {
  const { theme: appTheme } = useTheme();

  return (
    <Beam
      colorVariant="mono"
      staticColors
      strength={0.7}
      theme={theme ?? (appTheme === "system" ? "auto" : appTheme)}
      glowSize={glowSize ?? (busy ? 1.35 : undefined)}
      css={busy ? `${BUSY_CSS}${css ?? ""}` : css}
      data-busy={busy || undefined}
      {...props}
    />
  );
}

export { BorderBeam };
