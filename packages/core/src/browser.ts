import { z } from "zod";

export const browserCookie = z.object({
  name: z.string().min(1).max(256),
  value: z.string().max(16384),
  domain: z
    .string()
    .min(1)
    .max(253)
    .regex(/^\.?[a-zA-Z0-9.-]+$/),
  path: z.string().startsWith("/").max(2048).default("/"),
  expires: z.number().finite().optional(),
  expirationDate: z.number().finite().optional(),
  httpOnly: z.boolean().default(false),
  secure: z.boolean().default(true),
  sameSite: z
    .enum(["Strict", "Lax", "None", "strict", "lax", "no_restriction", "unspecified"])
    .optional(),
});

/** A whole browser profile's cookies, such as one imported from the desktop's Chrome. */
export const BROWSER_COOKIE_LIMIT = 10_000;

/** Cookie exports and Playwright storage state; local storage is deliberately not imported. */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- Cookie JSON is an external boundary; validate before using any field.
export function parseBrowserCookies(value: unknown) {
  const cookies = z
    .union([z.array(browserCookie), z.object({ cookies: z.array(browserCookie) })])
    .parse(value);

  return z
    .array(browserCookie)
    .min(1)
    .max(BROWSER_COOKIE_LIMIT)
    .parse(Array.isArray(cookies) ? cookies : cookies.cookies)
    .map(({ expirationDate, sameSite, ...cookie }) =>
      Object.assign(cookie, {
        expires: cookie.expires ?? expirationDate ?? -1,
        sameSite:
          sameSite === "Strict" || sameSite === "strict"
            ? ("Strict" as const)
            : sameSite === "None" || sameSite === "no_restriction"
              ? ("None" as const)
              : ("Lax" as const),
      }),
    );
}

/** Chromium target ids name a tab the same way in the agent's and the viewer's sessions. */
const browserTabId = z.string().regex(/^[A-F0-9]{16,64}$/i);

export const browserAction = z.discriminatedUnion("type", [
  z.object({ type: z.literal("navigate"), url: z.url().refine((url) => /^https?:\/\//.test(url)) }),
  z.object({ type: z.enum(["back", "forward", "reload", "clearCookies"]) }),
  z.object({ type: z.literal("tab"), id: browserTabId }),
  z.object({ type: z.literal("newTab") }),
  z.object({ type: z.literal("closeTab"), id: browserTabId }),
  z.object({
    type: z.literal("click"),
    x: z.number().min(0).max(4096),
    y: z.number().min(0).max(4096),
  }),
  z.object({ type: z.literal("text"), text: z.string().max(10000) }),
  z.object({
    type: z.literal("key"),
    key: z
      .string()
      .max(80)
      .regex(/^[A-Za-z0-9+_-]+$/),
  }),
  z.object({
    type: z.literal("scroll"),
    direction: z.enum(["up", "down"]),
    amount: z.number().int().min(1).max(2000),
  }),
  z.object({
    type: z.literal("cookies"),
    cookies: z.array(browserCookie).min(1).max(BROWSER_COOKIE_LIMIT),
  }),
  z.object({ type: z.literal("control"), owner: z.enum(["user", "agent"]) }),
  /** The pane's size in CSS pixels; pages lay out for the space they are shown in. */
  z.object({
    type: z.literal("resize"),
    width: z.number().int().min(320).max(3840),
    height: z.number().int().min(240).max(3840),
    /** Device pixels per CSS pixel: the screen's density times the pane's zoom. */
    scale: z.number().min(0.25).max(4).default(1),
  }),
]);

export type BrowserAction = z.infer<typeof browserAction>;

/** The message a failed viewer action returns, safe to show the person. */
export const browserActionError = z.object({ error: z.string().max(500) });
