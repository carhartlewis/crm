// PDF.js registers its message handler when the worker entry point runs.
// oxlint-disable-next-line import/no-unassigned-import -- this module owns the worker's event loop.
import "pdfjs-dist/build/pdf.worker.mjs";
