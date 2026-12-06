import { Effect } from "effect";
import {
  clip,
  endPath,
  PDFDocument,
  type PDFFont,
  popGraphicsState,
  pushGraphicsState,
  rectangle,
  rgb,
  StandardFonts,
} from "pdf-lib";
import { StampFailed } from "../errors.ts";

/**
 * The stamped copy of a capture (ADR 0058): an A4 PDF whose first page starts with the stamp
 * (time, address, actor, capture id and the original's SHA-256) and shows the screenshot at the
 * page's width. A tall full-page capture continues across as many pages as it needs, each with
 * the capture id and its page number. The original PNG is embedded unchanged. `stampPdf` is the
 * one named effect the capture service calls.
 */

const PAGE_WIDTH = 595.28;
const PAGE_HEIGHT = 841.89;
const MARGIN = 36;
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN * 2;
const STAMP_SIZE = 8.5;
const STAMP_LEADING = 12;
const FOOTER_SIZE = 7.5;

/** Room at the bottom of every page for its footer. */
const FOOTER_SPACE = 22;

/** Text the standard fonts can draw: WinAnsi, with anything else as `?`. */
function drawable(text: string) {
  return [...text]
    .map((char) => {
      const code = char.codePointAt(0) ?? 63;

      return code === 9 ? " " : code < 32 || (code > 126 && code < 160) || code > 255 ? "?" : char;
    })
    .join("");
}

/** `text` broken into lines no wider than `width`, at spaces when it can, else anywhere. */
function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const lines: string[] = [];
  let line = "";

  for (const char of drawable(text)) {
    const next = line + char;

    if (font.widthOfTextAtSize(next, size) <= width) {
      line = next;
      continue;
    }

    const space = line.lastIndexOf(" ");

    if (space > line.length / 2) {
      lines.push(line.slice(0, space));
      line = line.slice(space + 1) + char;
    } else {
      lines.push(line);
      line = char;
    }
  }

  if (line) lines.push(line);

  return lines;
}

export interface StampInput {
  readonly png: Uint8Array;
  readonly captureId: string;
  readonly lines: readonly string[];
  /** The PDF's creation time: the API's receive time, so the same capture gives the same file. */
  readonly createdAt: Date;
  readonly title: string;
}

export async function stampedPdf(input: StampInput): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const image = await pdf.embedPng(input.png);

  pdf.setTitle(drawable(`Evidence capture ${input.captureId}`));
  pdf.setSubject(drawable(input.title));
  pdf.setProducer("Comp AI");
  pdf.setCreator("Comp AI evidence capture");
  pdf.setCreationDate(input.createdAt);
  pdf.setModificationDate(input.createdAt);

  const scale = CONTENT_WIDTH / image.width;
  const drawnHeight = image.height * scale;

  const stamp = input.lines.flatMap((line) => wrap(line, font, STAMP_SIZE, CONTENT_WIDTH));
  const stampHeight = 14 + stamp.length * STAMP_LEADING + 10;

  // How much of the image each page shows: the first page under the stamp, the rest in full.
  const slices: number[] = [];
  let left = drawnHeight;
  let room = PAGE_HEIGHT - MARGIN - stampHeight - FOOTER_SPACE - MARGIN;

  while (left > 0) {
    const take = Math.min(left, room);
    slices.push(take);
    left -= take;
    room = PAGE_HEIGHT - MARGIN * 2 - FOOTER_SPACE;
  }

  let shown = 0;

  for (const [index, slice] of slices.entries()) {
    const page = pdf.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
    let top = PAGE_HEIGHT - MARGIN;

    if (index === 0) {
      page.drawText("Evidence capture", { x: MARGIN, y: top - 11, size: 11, font: bold });
      top -= 14 + 6;

      for (const line of stamp) {
        top -= STAMP_LEADING;
        page.drawText(line, { x: MARGIN, y: top + 3, size: STAMP_SIZE, font });
      }

      top -= 10;
      page.drawLine({
        start: { x: MARGIN, y: top + 4 },
        end: { x: PAGE_WIDTH - MARGIN, y: top + 4 },
        thickness: 0.5,
        color: rgb(0.6, 0.6, 0.6),
      });
    }

    // Show `slice` points of the image, starting `shown` points down from its top.
    const windowBottom = top - slice;

    page.pushOperators(
      pushGraphicsState(),
      rectangle(MARGIN, windowBottom, CONTENT_WIDTH, slice),
      clip(),
      endPath(),
    );
    page.drawImage(image, {
      x: MARGIN,
      y: top + shown - drawnHeight,
      width: CONTENT_WIDTH,
      height: drawnHeight,
    });
    page.pushOperators(popGraphicsState());
    page.drawRectangle({
      x: MARGIN,
      y: windowBottom,
      width: CONTENT_WIDTH,
      height: slice,
      borderColor: rgb(0.8, 0.8, 0.8),
      borderWidth: 0.5,
    });

    page.drawText(drawable(`Capture ${input.captureId} · Page ${index + 1} of ${slices.length}`), {
      x: MARGIN,
      y: MARGIN - 4,
      size: FOOTER_SIZE,
      font,
      color: rgb(0.4, 0.4, 0.4),
    });

    shown += slice;
  }

  return pdf.save({ useObjectStreams: false });
}

/** `stampedPdf` as one effect: a PNG that pdf-lib cannot read fails with `StampFailed`. */
export const stampPdf = (input: StampInput) =>
  Effect.tryPromise({ try: () => stampedPdf(input), catch: (cause) => new StampFailed({ cause }) });
