import { once } from "node:events";
import { crc32, createDeflate } from "node:zlib";

/** An area of the page in CSS pixels. */
export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** A decoded image: `width` × `height` pixels, four bytes each, in BGRA order (as Skia keeps them). */
export interface Bitmap {
  readonly width: number;
  readonly height: number;
  readonly bgra: Uint8Array;
}

/** Decodes one PNG. In the app, Electron's `nativeImage` does this. */
export type DecodePng = (png: Uint8Array) => Bitmap;

/** Tile sizes are multiples of this, so tile edges land on whole device pixels at 1, 1.25, 1.5 and 2×. */
const TILE_STEP = 4;

/** The smallest tile worth taking. A smaller view (a collapsed pane) gets one shot, as before. */
const MIN_TILE = 64;

/**
 * The clips that make up `area`: rows from the top, each row from the left, and no clip larger
 * than `view`. A chat tab is a `<webview>`, and a webview paints only the part of its page that
 * shows in the app window. A screenshot larger than that part does not come out whole: Chromium
 * repeats the painted part to fill it, so a 1440 px shot of an 848 px pane is the pane's picture
 * tiled 2 × 2. A clip that fits the view comes out whole, at any place on the page.
 */
export function screenshotTiles(area: Rect, view: { width: number; height: number }): Rect[][] {
  const across = Math.floor(view.width / TILE_STEP) * TILE_STEP;
  const down = Math.floor(view.height / TILE_STEP) * TILE_STEP;
  const width = Math.ceil(area.width);
  const height = Math.ceil(area.height);

  if (across < MIN_TILE || down < MIN_TILE || width < 1 || height < 1) return [[area]];

  const rows: Rect[][] = [];

  for (let top = 0; top < height; top += down) {
    const row: Rect[] = [];

    for (let left = 0; left < width; left += across)
      row.push({
        x: area.x + left,
        y: area.y + top,
        width: Math.min(across, width - left),
        height: Math.min(down, height - top),
      });

    rows.push(row);
  }

  return rows;
}

const PNG_SIGNATURE = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);

/** The PNG filter that stores each byte as its difference from the byte above it. */
const FILTER_UP = 2;

function pngChunk(type: string, data: Uint8Array) {
  const chunk = Buffer.alloc(12 + data.length);

  chunk.writeUInt32BE(data.length, 0);
  chunk.write(type, 4, "latin1");
  chunk.set(data, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, 8 + data.length)), 8 + data.length);

  return chunk;
}

/** Copies one line of a BGRA tile into an RGBA line, and undoes premultiplied alpha. */
function copyLine(tile: Bitmap, line: number, into: Uint8Array, offset: number) {
  const { bgra } = tile;
  const start = line * tile.width * 4;
  const end = start + tile.width * 4;

  for (let from = start, to = offset; from < end; from += 4, to += 4) {
    const alpha = bgra[from + 3] ?? 255;

    into[to + 3] = alpha;

    // A page's pixels are almost all opaque: those copy as they are.
    if (alpha === 255 || alpha === 0) {
      into[to] = bgra[from + 2] ?? 0;
      into[to + 1] = bgra[from + 1] ?? 0;
      into[to + 2] = bgra[from] ?? 0;
      continue;
    }

    const unpremultiply = 255 / alpha;

    into[to] = Math.min(255, Math.round((bgra[from + 2] ?? 0) * unpremultiply));
    into[to + 1] = Math.min(255, Math.round((bgra[from + 1] ?? 0) * unpremultiply));
    into[to + 2] = Math.min(255, Math.round((bgra[from] ?? 0) * unpremultiply));
  }
}

/**
 * Joins the tiles of one screenshot (`screenshotTiles`' rows, each tile a PNG) into one PNG. It
 * decodes and compresses one row at a time, so a tall page never holds all its pixels at once.
 * Tiles that do not line up (a row of mixed heights, rows of different widths) are an error, not
 * a picture with gaps.
 */
export async function joinTiles(
  rows: readonly (readonly Uint8Array[])[],
  decode: DecodePng,
): Promise<Uint8Array> {
  const deflate = createDeflate();
  const compressed: Buffer[] = [];
  const ended = once(deflate, "end");

  deflate.on("data", (chunk: Buffer) => compressed.push(chunk));

  let width = 0;
  let height = 0;
  let above = new Uint8Array(0);

  try {
    for (const row of rows) {
      const band = row.map(decode);
      const bandWidth = band.reduce((sum, tile) => sum + tile.width, 0);
      const bandHeight = band[0]?.height ?? 0;

      if (
        band.some(
          (tile) => tile.height !== bandHeight || tile.bgra.length < tile.width * tile.height * 4,
        )
      )
        throw new Error("The screenshot's parts do not line up.");

      if (height > 0 && bandWidth !== width)
        throw new Error("The screenshot's parts do not line up.");

      if (height === 0) {
        width = bandWidth;
        above = new Uint8Array(width * 4);
      }

      const stride = 1 + width * 4;
      const filtered = new Uint8Array(bandHeight * stride);
      const current = new Uint8Array(width * 4);

      for (let line = 0; line < bandHeight; line++) {
        let offset = 0;

        for (const tile of band) {
          copyLine(tile, line, current, offset);
          offset += tile.width * 4;
        }

        const start = line * stride;

        filtered[start] = FILTER_UP;

        for (let byte = 0; byte < current.length; byte++)
          filtered[start + 1 + byte] = ((current[byte] ?? 0) - (above[byte] ?? 0)) & 0xff;

        above.set(current);
      }

      height += bandHeight;

      // oxlint-disable-next-line no-await-in-loop -- one row at a time keeps memory to one row.
      if (!deflate.write(filtered)) await once(deflate, "drain");
    }

    if (width < 1 || height < 1) throw new Error("The screenshot is empty.");

    deflate.end();
    await ended;
  } catch (error) {
    deflate.destroy();
    throw error;
  }

  const header = Buffer.alloc(13);

  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  // 8 bits a channel, RGBA, deflate, no other filter method, not interlaced.
  header.set([8, 6, 0, 0, 0], 8);

  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk("IHDR", header),
    pngChunk("IDAT", Buffer.concat(compressed)),
    pngChunk("IEND", new Uint8Array(0)),
  ]);
}
