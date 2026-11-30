/*
 * The DMG window's background, drawn in a browser by `bun dmg-background.ts`: the welcome screen's
 * Paper grain gradient (light theme tokens, one fixed frame) with a stippled arrow from the app to
 * Applications. The page writes the finished PNG as a data URL into #out.
 */
import {
  // oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- Paper's own export name.
  GrainGradientShapes,
  ShaderFitOptions,
  ShaderMount,
  defaultObjectSizing,
  getShaderColorFromString,
  getShaderNoiseTexture,
  grainGradientFragmentShader,
} from "@paper-design/shaders";
import { ARROW, HEIGHT, SCALE, WIDTH } from "./layout.ts";

// The light theme's --background, --muted and --secondary (oklch 0.99, 0.97, 0.94), a step
// darker than the welcome screen so the waves still read behind Finder's icons.
const BACKGROUND = "rgb(252, 252, 252)";

const COLORS = [
  "rgb(236, 236, 236)",
  "rgb(214, 214, 214)",
  "rgb(244, 244, 244)",
  "rgb(196, 196, 196)",
];

/** Seeded, so every run draws the same grain. */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;

    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussian(next: () => number) {
  return Math.sqrt(-2 * Math.log(next() || 1e-9)) * Math.cos(2 * Math.PI * next());
}

/** Dots scattered along the arrow: sparse and wide at the tail, dense and tight at the head. */
function drawArrow(context: CanvasRenderingContext2D) {
  const next = random(46);
  const { fromX, toX, y: baseline, sag } = ARROW;

  const point = (t: number) => ({
    x: fromX + (toX - fromX) * t,
    y: baseline + Math.sin(Math.PI * t) * sag,
  });

  function dot(x: number, y: number, alpha: number, radius: number) {
    context.fillStyle = `rgba(20, 20, 20, ${alpha})`;
    context.beginPath();
    context.arc(x * SCALE, y * SCALE, radius * SCALE, 0, Math.PI * 2);
    context.fill();
  }

  // The trail: a wide haze at the tail that gathers into a line at the head.
  for (let index = 0; index < 2600; index++) {
    const t = next() ** 0.7;
    const { x, y: centre } = point(t);
    const spread = 9 * (1 - t) ** 1.4 + 0.5;
    dot(
      x + gaussian(next) * 1.2,
      centre + gaussian(next) * spread,
      0.06 + 0.5 * t ** 2.2,
      0.18 + next() * 0.32,
    );
  }

  // The head: two thin, slightly bowed strokes, as if drawn with the same dust.
  const head = point(1);
  const before = point(0.97);
  const angle = Math.atan2(head.y - before.y, head.x - before.x);
  const length = 13;

  for (const side of [-1, 1]) {
    const wing = angle + Math.PI - side * 0.6;

    for (let index = 0; index < 220; index++) {
      const along = next();
      const bow = Math.sin(Math.PI * along) * 1.2 * side;
      dot(
        head.x + Math.cos(wing) * along * length - Math.sin(wing) * bow + gaussian(next) * 0.3,
        head.y + Math.sin(wing) * along * length + Math.cos(wing) * bow + gaussian(next) * 0.3,
        0.4 + 0.25 * (1 - along),
        0.22 + next() * 0.22,
      );
    }
  }
}

// Headless Chrome may not run animation frames, so wait on timers.
function wait(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function render() {
  const host = document.createElement("div");
  host.style.cssText = `position:fixed;inset:0;width:${WIDTH}px;height:${HEIGHT}px`;
  document.body.append(host);

  const noise = getShaderNoiseTexture();

  if (!noise) throw new Error("No noise texture");

  if (!noise.complete)
    await new Promise((resolve, reject) => {
      noise.addEventListener("load", resolve, { once: true });
      noise.addEventListener("error", reject, { once: true });
    });

  const mount = new ShaderMount(
    host,
    grainGradientFragmentShader,
    {
      u_colorBack: getShaderColorFromString(BACKGROUND),
      u_colors: COLORS.map((color) => getShaderColorFromString(color)),
      u_colorsCount: COLORS.length,
      u_softness: 0.7,
      u_intensity: 0.35,
      u_noise: 0.3,
      // oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- the shader's own uniform.
      u_shape: GrainGradientShapes.corners,
      u_noiseTexture: noise,
      u_fit: ShaderFitOptions[defaultObjectSizing.fit],
      u_scale: 1,
      u_rotation: 0,
      u_offsetX: defaultObjectSizing.offsetX,
      u_offsetY: defaultObjectSizing.offsetY,
      u_originX: defaultObjectSizing.originX,
      u_originY: defaultObjectSizing.originY,
      u_worldWidth: defaultObjectSizing.worldWidth,
      u_worldHeight: defaultObjectSizing.worldHeight,
    },
    { preserveDrawingBuffer: true },
    0,
    9000,
    SCALE,
  );

  await wait(1000);

  const shader = host.querySelector("canvas");

  if (!shader) throw new Error("The shader made no canvas");

  const output = document.createElement("canvas");
  output.width = WIDTH * SCALE;
  output.height = HEIGHT * SCALE;
  const context = output.getContext("2d");

  if (!context) throw new Error("No 2D context");

  context.drawImage(shader, 0, 0, output.width, output.height);
  mount.dispose();
  drawArrow(context);

  const out = document.createElement("pre");
  out.id = "out";
  out.textContent = output.toDataURL("image/png");
  document.body.append(out);
}

render().catch((error) => {
  const out = document.createElement("pre");
  out.id = "error";
  out.textContent = String(error);
  document.body.append(out);
});
