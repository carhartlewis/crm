import { deflateSync } from "node:zlib";

/** One PNG chunk: length, type, data and CRC. */
function chunk(type: string, data: Uint8Array) {
  const body = new Uint8Array(4 + data.length);
  body.set(new TextEncoder().encode(type), 0);
  body.set(data, 4);

  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(body, 4);
  view.setUint32(8 + data.length, Bun.hash.crc32(body));

  return out;
}

/** A solid-colour RGB PNG of any size, for capture tests. */
export function solidPng(
  width: number,
  height: number,
  rgb: readonly [number, number, number] = [40, 120, 200],
) {
  const header = new Uint8Array(13);
  const headerView = new DataView(header.buffer);
  headerView.setUint32(0, width);
  headerView.setUint32(4, height);
  header.set([8, 2, 0, 0, 0], 8);

  const row = new Uint8Array(1 + width * 3);

  for (let x = 0; x < width; x += 1) row.set(rgb, 1 + x * 3);

  const raw = new Uint8Array(row.length * height);

  for (let y = 0; y < height; y += 1) raw.set(row, y * row.length);

  const parts = [
    Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", new Uint8Array(deflateSync(raw))),
    chunk("IEND", new Uint8Array()),
  ];

  const png = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;

  for (const part of parts) {
    png.set(part, offset);
    offset += part.length;
  }

  return png;
}
