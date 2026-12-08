import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { CertificateWatermark } from "./certificate-watermark.tsx";

test("draws the wave lines in the text colour, hidden from screen readers", () => {
  const html = renderToStaticMarkup(<CertificateWatermark />);

  expect(html).toContain('aria-hidden="true"');
  expect(html).toContain('stroke="currentColor"');
  expect(html).toContain('preserveAspectRatio="xMidYMid slice"');
});

test("raises the mark in the lines, darker toward its full strength, with the lights off at rest", () => {
  const html = renderToStaticMarkup(<CertificateWatermark />);

  const strengths = [...html.matchAll(/stroke-opacity="([\d.]+)"/g)].map(([, value]) =>
    Number(value),
  );

  // The paper, the mark's eight steps each darker than the last, then the pointer's two lights.
  const [paper, ...rest] = strengths;
  const mark = rest.slice(0, -2);

  expect(paper).toBeCloseTo(0.07);
  expect(mark).toHaveLength(8);
  expect(mark).toEqual(mark.toSorted((a, b) => a - b));
  expect(mark.at(-1)).toBeCloseTo(0.2);
  expect(rest.slice(-2)).toEqual([0, 0]);
});
