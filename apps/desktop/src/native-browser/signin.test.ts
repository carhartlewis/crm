import { describe, expect, test } from "bun:test";
import {
  decodeSigninCode,
  decodeSite,
  type ElectronCookie,
  sendSignin,
  signinCookies,
  toBrowserCookie,
} from "./signin.ts";

const cookie = (domain: string, extra: Partial<ElectronCookie> = {}): ElectronCookie => ({
  name: `c-${domain}`,
  value: "secret",
  domain,
  path: "/",
  secure: true,
  httpOnly: true,
  ...extra,
});

describe("sign-in cookies (ADR 0058)", () => {
  test("maps Electron cookies to the shape agent-browser loads", () => {
    expect(
      toBrowserCookie(
        cookie(".google.com", { expirationDate: 1_900_000_000.6, sameSite: "strict" }),
      ),
    ).toEqual({
      name: "c-.google.com",
      value: "secret",
      domain: ".google.com",
      path: "/",
      expires: 1_900_000_000,
      httpOnly: true,
      secure: true,
      sameSite: "Strict",
    });

    expect(
      toBrowserCookie(cookie("a.example", { session: true, sameSite: "no_restriction" })),
    ).toMatchObject({ expires: -1, sameSite: "None" });
    expect(toBrowserCookie({ name: "x", value: "y" })).toBeNull();
  });

  test("keeps only the site's cookies and its subdomains'", () => {
    const kept = signinCookies(
      [cookie(".google.com"), cookie("admin.google.com"), cookie("google.com.evil.example")],
      "google.com",
    );

    expect(kept.map((each) => each.domain)).toEqual([".google.com", "admin.google.com"]);
  });

  test("accepts only a save code and a registrable site", () => {
    const code = `bsc1_${"A".repeat(43)}`;

    expect(decodeSigninCode(code)).toBe(code);
    expect(() => decodeSigninCode("da1_nope")).toThrow();
    expect(decodeSite("google.com")).toBe("google.com");
    expect(() => decodeSite("admin.google.com")).toThrow();
    expect(() => decodeSite("Google.com")).toThrow();
  });

  test("posts the code and cookies, and says the API's reason when it refuses", async () => {
    const sent: { url: string; init: RequestInit }[] = [];

    const ok = await sendSignin(
      {
        apiUrl: "https://api.example",
        fetch: async (url, init) => {
          sent.push({ url, init });

          return Response.json({ id: "bsn_1", txid: 1 });
        },
      },
      { code: "bsc1_x", url: "https://admin.google.com", cookies: [] },
    );

    expect(ok).toEqual({ id: "bsn_1", txid: 1 });
    expect(sent[0]?.url).toBe("https://api.example/api/browser-signins");
    expect(sent[0]?.init.method).toBe("POST");

    await expect(
      sendSignin(
        {
          apiUrl: "https://api.example",
          fetch: async () => Response.json({ message: "Sign in first." }, { status: 400 }),
        },
        { code: "bsc1_x", url: "https://admin.google.com", cookies: [] },
      ),
    ).rejects.toThrow("Sign in first.");
  });
});
