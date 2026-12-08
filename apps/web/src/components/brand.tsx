/** The Comp AI mark's outline in a 272-unit square: M, L, Q and Z commands only. */
export const COMP_MARK_PATH =
  "M199.73 49.56L199.73 49.56Q195.47 46.24 191.20 42.92L151.80 12.28Q136.01 0.00 120.22 12.28L15.79 93.49Q0.00 105.77 0.00 125.77L0.00 146.22Q0.00 166.22 15.79 178.50L120.22 259.72Q136.01 272.00 151.80 259.72L256.21 178.50Q272.00 166.22 272.00 146.22L272.00 125.77Q272.00 105.77 256.21 93.49L208.27 56.21Q204.00 52.88 199.73 49.56ZM151.80 38.91L167.48 51.10Q178.35 59.55 167.47 68.00L157.57 75.70Q156.60 76.45 155.63 77.20L155.63 77.20Q154.65 77.96 153.68 77.20L145.33 70.71Q136.01 63.46 126.69 70.71L90.93 98.52Q81.61 105.77 90.93 113.02L91.69 113.61Q100.25 120.27 108.81 126.93L108.81 126.93Q117.37 133.59 125.93 140.25L126.69 140.84Q136.01 148.09 145.33 140.84L181.09 113.00Q190.40 105.76 181.09 98.51L172.75 92.02Q171.78 91.26 172.75 90.51L172.75 90.51Q173.72 89.75 174.70 89.00L184.60 81.31Q195.48 72.86 206.35 81.31L226.91 97.31Q237.79 105.77 226.92 114.23L226.92 114.23Q216.04 122.69 205.16 131.15L151.81 172.65Q136.02 184.93 120.23 172.66L102.24 158.66Q93.69 152.01 85.13 145.36L85.13 145.36Q76.57 138.71 68.01 132.05L66.28 130.70Q55.98 122.70 45.69 114.70L45.11 114.24Q34.24 105.78 45.12 97.33L120.22 38.91Q136.01 26.63 151.80 38.91Z";

/** The Comp AI logo (from trycomp.ai), drawn in the current text color. */
export function CompLogo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 272 272" className={className} aria-hidden>
      <path fill="currentColor" d={COMP_MARK_PATH} />
    </svg>
  );
}

/** The agent's mark over an empty chat, wherever a chat starts: the plain Comp AI logo. */
export function ChatMark() {
  return <CompLogo className="size-8 shrink-0 text-foreground" />;
}

/** App mark: the Comp AI logo on a soft tile. */
export function AppMark() {
  return (
    <div className="flex size-20 items-center justify-center rounded-3xl bg-card shadow-xl ring-1 ring-border">
      <CompLogo className="size-11 text-foreground" />
    </div>
  );
}

/**
 * The desktop app's icon beside other apps' 48 px icons: the Comp AI logo on a tile, with the
 * same margin macOS icons keep. White with a dark logo in dark mode, as in the Dock.
 */
export function AppIcon({ className }: { className?: string }) {
  return (
    <div className={className}>
      <div className="flex size-12 items-center justify-center p-1">
        <div className="flex size-full items-center justify-center rounded-lg bg-foreground text-background shadow-sm ring-1 ring-border">
          <CompLogo className="size-6" />
        </div>
      </div>
    </div>
  );
}
