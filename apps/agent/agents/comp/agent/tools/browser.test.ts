import { expect, test } from "bun:test";
import browser from "./browser.ts";

type Label = Exclude<typeof browser.label, false | undefined>;

type Input = Parameters<NonNullable<Label["start"]>>[0];

/** The words the chat shows when the agent makes a browser call with these steps. */
function startLabel(steps: Input["steps"]) {
  const label = browser.label;

  if (!label) throw new Error("The browser tool has no label");

  return label.start?.({ steps });
}

test("a browser call reads in the chat as the pane shows its first step", () => {
  expect(startLabel([{ action: "capture", args: [] }])).toBe(
    "Capturing the whole page as evidence",
  );
  expect(startLabel([{ action: "capture", args: ["viewport"] }])).toBe("Capturing evidence");
  expect(
    startLabel([
      { action: "click", args: ["@e1"] },
      { action: "open", args: ["https://app.example.com/users"] },
    ]),
  ).toBe("Opening app.example.com");
});

test("a call with no step the pane shows reads as using the browser", () => {
  expect(startLabel([{ action: "fill", args: ["@e2", "Ada"] }])).toBe("Using the browser");
});
