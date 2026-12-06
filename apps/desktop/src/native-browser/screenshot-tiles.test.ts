import { expect, test } from "bun:test";
import { inflateSync } from "node:zlib";
import { type BrowserTab, CAPTURE_WIDTH, type CdpParams, wideScreenshot } from "./cdp.ts";
import { type Bitmap, joinTiles, type Rect, screenshotTiles } from "./screenshot-tiles.ts";

/** Reads a PNG that `joinTiles` wrote (8-bit RGBA, filters None or Up) back into RGBA pixels. */
function readPng(png: Uint8Array) {
  const bytes = Buffer.from(png);
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  const idat: Buffer[] = [];

  for (let at = 8; at < bytes.length; ) {
    const length = bytes.readUInt32BE(at);
    const type = bytes.toString("latin1", at + 4, at + 8);

    if (type === "IDAT") idat.push(bytes.subarray(at + 8, at + 8 + length));
    at += 12 + length;
  }

  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * 4;
  const pixels = new Uint8Array(height * stride);

  for (let line = 0; line < height; line++) {
    const filter = raw[line * (stride + 1)];

    if (filter !== 0 && filter !== 2) throw new Error(`Filter ${filter} is not expected`);

    for (let byte = 0; byte < stride; byte++) {
      const value = raw[line * (stride + 1) + 1 + byte] ?? 0;
      const above = filter === 2 && line > 0 ? (pixels[(line - 1) * stride + byte] ?? 0) : 0;

      pixels[line * stride + byte] = (value + above) & 0xff;
    }
  }

  const at = (x: number, y: number) => [
    ...pixels.subarray((y * width + x) * 4, (y * width + x) * 4 + 4),
  ];

  return { width, height, at };
}

/** A bitmap of one colour, given as RGBA and stored as BGRA. */
function solid(width: number, height: number, [r, g, b, a]: readonly number[]): Bitmap {
  const bgra = new Uint8Array(width * height * 4);

  for (let index = 0; index < bgra.length; index += 4)
    bgra.set([b ?? 0, g ?? 0, r ?? 0, a ?? 255], index);

  return { width, height, bgra };
}

/** Tiles in tests are "PNGs" that name their bitmap: the decoder looks the name up. */
function namedTiles(bitmaps: Map<string, Bitmap>) {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  return {
    png: (name: string) => encoder.encode(name),
    decode: (png: Uint8Array) => {
      const bitmap = bitmaps.get(decoder.decode(png));

      if (!bitmap) throw new Error("Unknown tile");

      return bitmap;
    },
  };
}

test("a shot larger than the tab's view is split into parts no larger than the view, covering it once", () => {
  const area = { x: 0, y: 0, width: 1440, height: 2000 };
  const rows = screenshotTiles(area, { width: 848, height: 679 });

  // Sizes round down to a multiple of 4 CSS px: 679 becomes 676.
  expect(rows.map((row) => row.map((part) => [part.x, part.y, part.width, part.height]))).toEqual([
    [
      [0, 0, 848, 676],
      [848, 0, 592, 676],
    ],
    [
      [0, 676, 848, 676],
      [848, 676, 592, 676],
    ],
    [
      [0, 1352, 848, 648],
      [848, 1352, 592, 648],
    ],
  ]);

  const covered = rows.flat().reduce((sum, part) => sum + part.width * part.height, 0);

  expect(covered).toBe(area.width * area.height);
});

test("a shot that fits the view, or a view too small to split by, stays one capture", () => {
  const area: Rect = { x: 10, y: 20, width: 800, height: 600 };

  expect(screenshotTiles(area, { width: 848, height: 679 })).toEqual([[area]]);
  expect(
    screenshotTiles({ x: 0, y: 0, width: 1440, height: 900 }, { width: 848, height: 0 }),
  ).toEqual([[{ x: 0, y: 0, width: 1440, height: 900 }]]);
});

test("joined parts make one PNG with each part in its place", async () => {
  const { png, decode } = namedTiles(
    new Map([
      ["top-left", solid(3, 2, [255, 0, 0, 255])],
      ["top-right", solid(1, 2, [0, 255, 0, 255])],
      ["bottom-left", solid(3, 1, [0, 0, 255, 255])],
      ["bottom-right", solid(1, 1, [255, 255, 255, 255])],
    ]),
  );

  const joined = readPng(
    await joinTiles(
      [
        [png("top-left"), png("top-right")],
        [png("bottom-left"), png("bottom-right")],
      ],
      decode,
    ),
  );

  expect([joined.width, joined.height]).toEqual([4, 3]);
  expect(joined.at(0, 0)).toEqual([255, 0, 0, 255]);
  expect(joined.at(2, 1)).toEqual([255, 0, 0, 255]);
  expect(joined.at(3, 0)).toEqual([0, 255, 0, 255]);
  expect(joined.at(1, 2)).toEqual([0, 0, 255, 255]);
  expect(joined.at(3, 2)).toEqual([255, 255, 255, 255]);
});

test("a part with premultiplied alpha comes out with its own colour", async () => {
  // 50% red, premultiplied: red is stored as 128.
  const { png, decode } = namedTiles(new Map([["half", solid(1, 1, [128, 0, 0, 128])]]));
  const joined = readPng(await joinTiles([[png("half")]], decode));

  expect(joined.at(0, 0)).toEqual([255, 0, 0, 128]);
});

test("parts that do not line up are an error, not a picture with gaps", async () => {
  const { png, decode } = namedTiles(
    new Map([
      ["wide", solid(4, 2, [0, 0, 0, 255])],
      ["narrow", solid(3, 2, [0, 0, 0, 255])],
      ["short", solid(1, 1, [0, 0, 0, 255])],
    ]),
  );

  await expect(joinTiles([[png("wide")], [png("narrow")]], decode)).rejects.toThrow(
    "do not line up",
  );
  await expect(joinTiles([[png("wide"), png("short")]], decode)).rejects.toThrow("do not line up");
});

/**
 * Decodes a `webviewTab` shot: its clip, painted one device pixel a CSS pixel. Red is the part's
 * x / 100, green its y / 100.
 */
function decodeClipPng(png: Uint8Array): Bitmap {
  const clip = JSON.parse(new TextDecoder().decode(png));

  return solid(clip.width, clip.height, [
    Math.round(clip.x / 100),
    Math.round(clip.y / 100),
    0,
    255,
  ]);
}

/**
 * A webview's page, as the bug shows it: its pane is `pane` CSS px, and an override lays the page
 * out wider. Each shot is a fake PNG that names its clip; the decoder paints a clip in a colour
 * made from its place, so the joined picture shows where each part went.
 */
function webviewTab(pane: { width: number; height: number }, contentHeight: number) {
  const shots: CdpParams[] = [];
  const methods: string[] = [];
  let width = pane.width;

  const tab: BrowserTab = {
    id: "TAB1",
    url: () => "https://admin.google.com/ac/security/2sv",
    title: () => "2-Step Verification",
    async send(method, params): Promise<CdpParams> {
      methods.push(method);

      if (method === "Emulation.setDeviceMetricsOverride") width = Number(params?.["width"]);

      if (method === "Emulation.clearDeviceMetricsOverride") width = pane.width;

      if (method === "Page.getLayoutMetrics")
        return {
          cssLayoutViewport: { clientWidth: width, clientHeight: pane.height },
          cssContentSize: { width, height: contentHeight },
        };

      if (method === "Page.captureScreenshot") {
        shots.push(params ?? {});

        return { data: Buffer.from(JSON.stringify(params?.["clip"])).toString("base64") };
      }

      return {};
    },
    onEvent: () => () => undefined,
  };

  return { tab, shots, methods, decodePng: decodeClipPng };
}

test("a full-page capture of a narrow pane is captured in pane-sized parts and joined whole (ADR 0058)", async () => {
  // The pane of cap_2hSpFkflCItrcVfiUowIr686.
  const { tab, shots, methods, decodePng } = webviewTab({ width: 848, height: 679 }, 1400);

  const result = await wideScreenshot(
    tab,
    { format: "png", captureBeyondViewport: true },
    { settle: async () => {}, decodePng },
  );

  // No part is larger than what the pane paints, so no part repeats the pane.
  for (const shot of shots) {
    expect(shot).toMatchObject({ format: "png", captureBeyondViewport: true });
    expect(Object(shot["clip"]).width).toBeLessThanOrEqual(848);
    expect(Object(shot["clip"]).height).toBeLessThanOrEqual(679);
  }

  expect(shots).toHaveLength(6);
  expect(methods.at(-1)).toBe("Emulation.clearDeviceMetricsOverride");

  const joined = readPng(Uint8Array.fromBase64(String(result["data"])));

  // The whole page at the capture width.
  expect([joined.width, joined.height]).toEqual([CAPTURE_WIDTH, 1400]);
  // Each place shows the part captured for it: the page at (900, 700) is the part at (848, 676).
  expect(joined.at(0, 0)).toEqual([0, 0, 0, 255]);
  expect(joined.at(900, 700)).toEqual([8, 7, 0, 255]);
  expect(joined.at(1439, 1399)).toEqual([8, 14, 0, 255]);
});

test("a viewport capture of a narrow pane is joined at the desktop width too", async () => {
  const { tab, shots, decodePng } = webviewTab({ width: 848, height: 679 }, 2000);

  const result = await wideScreenshot(
    tab,
    { format: "png" },
    { settle: async () => {}, decodePng },
  );

  expect(shots.every((shot) => shot["captureBeyondViewport"] === false)).toBe(true);

  const joined = readPng(Uint8Array.fromBase64(String(result["data"])));

  expect([joined.width, joined.height]).toEqual([CAPTURE_WIDTH, 900]);
});

test("a wide pane's full-page capture taller than the pane is captured in parts as the driver asked", async () => {
  const { tab, shots, methods, decodePng } = webviewTab({ width: 1600, height: 700 }, 1600);

  const result = await wideScreenshot(
    tab,
    {
      format: "png",
      captureBeyondViewport: true,
      clip: { x: 0, y: 0, width: 1600, height: 1600, scale: 1 },
    },
    { decodePng },
  );

  expect(methods).not.toContain("Emulation.setDeviceMetricsOverride");
  expect(shots.map((shot) => Object(shot["clip"]).y)).toEqual([0, 700, 1400]);

  const joined = readPng(Uint8Array.fromBase64(String(result["data"])));

  expect([joined.width, joined.height]).toEqual([1600, 1600]);
});

test("a shot that fits the pane is one capture, with nothing to join", async () => {
  const { tab, shots, decodePng } = webviewTab({ width: 1600, height: 1000 }, 900);

  const result = await wideScreenshot(
    tab,
    { format: "png", captureBeyondViewport: true },
    { decodePng },
  );

  expect(shots).toHaveLength(1);
  expect(JSON.parse(Buffer.from(String(result["data"]), "base64").toString())).toEqual({
    x: 0,
    y: 0,
    width: 1600,
    height: 900,
    scale: 1,
  });
});
