/** Decodes a JPEG off the main thread; injectable for tests. */
export type FrameDecoder = (jpeg: Uint8Array) => Promise<ImageBitmap>;

const decodeJpeg: FrameDecoder = (jpeg) =>
  createImageBitmap(new Blob([jpeg.slice()], { type: "image/jpeg" }));

/** Where frames are drawn: a 2D context and a backing store sized to the frame. */
export interface PaintTarget {
  readonly width: number;
  readonly height: number;
  resize(width: number, height: number): void;
  draw(bitmap: ImageBitmap): void;
}

export function canvasTarget(canvas: HTMLCanvasElement): PaintTarget | null {
  const context = canvas.getContext("2d");

  if (!context) return null;

  return {
    get width() {
      return canvas.width;
    },
    get height() {
      return canvas.height;
    },
    resize(width, height) {
      canvas.width = width;
      canvas.height = height;
    },
    draw: (bitmap) => context.drawImage(bitmap, 0, 0),
  };
}

/**
 * Paints JPEG frames outside React, as T3 Code does: one decode at a time, and only the newest
 * waiting frame is kept, so a slow screen never builds a backlog. `painted` runs once a frame is
 * on screen (the pane acks it then); a frame replaced while waiting runs it too, so its ack
 * isn't lost.
 */
export function createFramePainter(target: PaintTarget, decode: FrameDecoder = decodeJpeg) {
  let decoding = false;
  let stopped = false;
  let waiting: { jpeg: Uint8Array; painted?: (() => void) | undefined } | null = null;

  function draw(jpeg: Uint8Array, painted?: () => void) {
    decoding = true;

    void decode(jpeg)
      .then((bitmap) => {
        if (!stopped) {
          if (target.width !== bitmap.width || target.height !== bitmap.height)
            target.resize(bitmap.width, bitmap.height);

          target.draw(bitmap);
        }

        bitmap.close();

        return undefined;
      })
      .catch(() => undefined)
      .finally(() => {
        decoding = false;
        painted?.();

        const next = waiting;
        waiting = null;

        if (next && !stopped) draw(next.jpeg, next.painted);
      });
  }

  return {
    paint(jpeg: Uint8Array, painted?: () => void) {
      if (stopped) {
        painted?.();

        return;
      }

      if (!decoding) {
        draw(jpeg, painted);

        return;
      }

      waiting?.painted?.();
      waiting = { jpeg, painted };
    },
    stop() {
      stopped = true;
      waiting?.painted?.();
      waiting = null;
    },
  };
}

export type FramePainter = ReturnType<typeof createFramePainter>;
