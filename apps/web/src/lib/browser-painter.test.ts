import { expect, test } from "bun:test";
import { createFramePainter, type PaintTarget } from "./browser-painter.ts";

/** What the painter reads of a decoded frame. */
class FakeBitmap implements ImageBitmap {
  readonly width = 10;
  readonly height = 10;

  constructor(private readonly onClose: () => void) {}

  close() {
    this.onClose();
  }
}

/** A decode the test finishes, and a target that records what it drew. */
function setup() {
  const pending: (() => void)[] = [];
  const drawn: number[] = [];
  const closed: number[] = [];
  const ids = new WeakMap<ImageBitmap, number>();

  const decode = (jpeg: Uint8Array) =>
    new Promise<ImageBitmap>((resolve) => {
      const id = jpeg[0] ?? 0;

      pending.push(() => {
        const bitmap = new FakeBitmap(() => closed.push(id));
        ids.set(bitmap, id);
        resolve(bitmap);
      });
    });

  const target: PaintTarget = {
    width: 0,
    height: 0,
    resize() {},
    draw: (bitmap) => drawn.push(ids.get(bitmap) ?? -1),
  };

  return { pending, drawn, closed, painter: createFramePainter(target, decode) };
}

const settle = () => Bun.sleep(0);

test("one decode at a time: frames that arrive meanwhile keep only the newest", async () => {
  const { pending, drawn, closed, painter } = setup();
  const painted: number[] = [];

  for (const id of [1, 2, 3]) painter.paint(new Uint8Array([id]), () => painted.push(id));

  expect(pending).toHaveLength(1);
  // 2 was replaced by 3 while waiting; its callback still runs, so its ack isn't lost.
  expect(painted).toEqual([2]);

  pending.shift()?.();
  await settle();
  pending.shift()?.();
  await settle();

  expect(drawn).toEqual([1, 3]);
  expect(closed).toEqual([1, 3]);
  expect(painted).toEqual([2, 1, 3]);
});

test("a stopped painter draws nothing more but still settles callbacks", async () => {
  const { pending, drawn, painter } = setup();
  const painted: number[] = [];

  painter.paint(new Uint8Array([1]), () => painted.push(1));
  painter.stop();
  pending.shift()?.();
  await settle();
  painter.paint(new Uint8Array([2]), () => painted.push(2));

  expect(drawn).toEqual([]);
  expect(painted).toEqual([1, 2]);
});
