import { chromium } from "playwright-core";
import serverless from "@sparticuz/chromium";

// Inspect the built SSR application and its hydrated page at both supported form factors.
const entry = new URL("../dist/server/server.js", import.meta.url);
const { default: app } = await import(entry.href);

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const url = new URL(request.url);

    if (url.pathname.startsWith("/assets/") && !url.pathname.includes("..")) {
      const file = Bun.file(new URL("../dist/client" + url.pathname, import.meta.url));

      if (await file.exists()) return new Response(file);
    }

    return app.fetch(request);
  },
});

try {
  const response = await fetch(server.url);

  if (!response.ok || !/<main[\s>]/i.test(await response.text()))
    throw new Error("Expected server-rendered main content.");

  const browser = await chromium.launch(
    process.arch === "arm64"
      ? {}
      : { args: serverless.args, executablePath: await serverless.executablePath() },
  );

  try {
    await Promise.all(
      [390, 1280].map(async (width) => {
        const page = await browser.newPage({ viewport: { width, height: 850 } });
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        await page.goto(server.url.href, { waitUntil: "networkidle" });
        await page.getByRole("main").waitFor();

        const issues = await page.evaluate(() => ({
          overflow: document.documentElement.scrollWidth > innerWidth + 1,
          images: [...document.images].flatMap((image) =>
            !image.complete || !image.naturalWidth ? [image.alt] : [],
          ),
        }));

        if (errors.length || issues.overflow || issues.images.length)
          throw new Error(JSON.stringify({ width, errors, issues }));
        await page.close();
      }),
    );
  } finally {
    await browser.close();
  }
} finally {
  server.stop(true);
}
