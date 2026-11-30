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

/** Cookie exports and Playwright storage state; local storage is deliberately not imported. */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- Cookie JSON is an external boundary; validate before using any field.
export function parseBrowserCookies(value: unknown) {
  const cookies = z
    .union([z.array(browserCookie), z.object({ cookies: z.array(browserCookie) })])
    .parse(value);

  return z
    .array(browserCookie)
    .min(1)
    .max(500)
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

export const browserAction = z.discriminatedUnion("type", [
  z.object({ type: z.literal("navigate"), url: z.url().refine((url) => /^https?:\/\//.test(url)) }),
  z.object({ type: z.enum(["back", "forward", "reload", "clearCookies"]) }),
  z.object({ type: z.literal("tab"), id: z.string().regex(/^t\d+$/) }),
  z.object({ type: z.literal("newTab") }),
  z.object({ type: z.literal("closeTab"), id: z.string().regex(/^t\d+$/) }),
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
  z.object({ type: z.literal("cookies"), cookies: z.array(browserCookie).min(1).max(500) }),
  z.object({ type: z.literal("control"), owner: z.enum(["user", "agent"]) }),
]);

export type BrowserAction = z.infer<typeof browserAction>;

export const browserView = z.object({
  connected: z.boolean(),
  network: z.enum(["device", "cloud"]).default("cloud"),
  networkConnected: z.boolean().default(true),
  owner: z.enum(["user", "agent"]),
  url: z.string().max(8192),
  title: z.string().max(1024),
  image: z.string().max(3_000_000).nullable(),
  tabs: z
    .array(z.object({ id: z.string(), title: z.string(), url: z.string(), active: z.boolean() }))
    .max(100),
  updatedAt: z.number(),
});

export type BrowserView = z.infer<typeof browserView>;
