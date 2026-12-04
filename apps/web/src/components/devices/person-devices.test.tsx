import { expect, test } from "bun:test";
import type { DeviceChecksState } from "@comp/core/desktop";
import { renderToStaticMarkup } from "react-dom/server";
import { PersonDevices } from "./person-devices.tsx";

const viewer = { userId: "usr_pat", workspaceId: "ws_acme" };
const now = new Date("2026-12-03T12:00:00.000Z");

const enrolled: DeviceChecksState = {
  status: "enrolled",
  account: viewer,
  checkedInAt: now.getTime() - 2 * 3_600_000,
  message: null,
};

const render = (props: {
  place: "desktop" | "browser";
  own: boolean;
  state: DeviceChecksState | null;
}) =>
  renderToStaticMarkup(
    <PersonDevices now={now} onRowClick={() => undefined} rows={[]} viewer={viewer} {...props} />,
  );

test("in a browser, your own Devices tab links to Comp AI for desktop", () => {
  const html = render({ place: "browser", own: true, state: null });

  expect(html).toContain("Download Comp AI for desktop");
  expect(html).toContain("Comp AI for desktop is this app on your computer, with device checks.");
});

test("inside the desktop app, your own Devices tab shows this computer and no download", () => {
  const html = render({ place: "desktop", own: true, state: enrolled });

  expect(html).not.toMatch(/download|install/i);
  expect(html).toContain("No devices yet.");
  expect(html).toContain(
    "This computer reports its checks while Comp AI is open. Last checked in 2h ago.",
  );
});

test("inside the desktop app, someone else's Devices tab says only that there are none", () => {
  const html = render({ place: "desktop", own: false, state: enrolled });

  expect(html).not.toMatch(/download|install|this computer/i);
  expect(html).toContain("No devices yet.");
});
