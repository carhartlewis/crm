import { Schema } from "effect";

export const parseMention = Schema.decodeUnknownSync(
  Schema.Struct({
    id: Schema.String,
    name: Schema.String,
    logo: Schema.NullOr(Schema.String),
    position: Schema.Number,
  }),
);

const parseReturn = Schema.decodeUnknownSync(
  Schema.Struct({
    draftKey: Schema.String,
    integration: Schema.String,
    href: Schema.String,
    at: Schema.Number,
    name: Schema.String,
    logo: Schema.NullOr(Schema.String),
    position: Schema.Number,
  }),
);

export function rememberConnect(
  draftKey: string,
  integration: string,
  name: string,
  logo: string | null,
  position: number,
) {
  sessionStorage.setItem(
    "comp:composer:connect",
    JSON.stringify({
      draftKey,
      integration,
      name,
      logo,
      position,
      href: location.href,
      at: Date.now(),
    }),
  );
}

export function finishComposerConnect(
  userId: string,
  workspaceId: string,
  result: URLSearchParams,
) {
  const raw = sessionStorage.getItem("comp:composer:connect");

  if (!raw || !(result.has("connected") || result.has("error"))) return;
  sessionStorage.removeItem("comp:composer:connect");

  try {
    const { href, draftKey, integration, at, name, logo, position } = parseReturn(JSON.parse(raw));
    const url = new URL(href);
    const app = result.get("connected") ?? result.get("app");

    if (
      url.origin !== location.origin ||
      !draftKey.startsWith(`comp:draft:${userId}:${workspaceId}:`) ||
      Date.now() - at > 30 * 60_000 ||
      (app && app !== integration)
    )
      return;
    const id = result.get("connection");

    if (result.get("connected") === integration && id)
      localStorage.setItem(
        draftKey + ":new-mention",
        JSON.stringify({ id: `connection:${id}`, name, logo, position }),
      );

    return url.href;
  } catch {
    return;
  }
}
