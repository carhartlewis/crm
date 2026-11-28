import { brotliCompressSync } from "node:zlib";
import { Option, Schema } from "effect";

export interface Budgets {
  coldEntryJs: number;
  firstViewCss: number;
  /** Per route: the route-specific JS a navigation to it loads at startup (see `routeStartupFiles`). */
  routeStartupJs: number;
  /**
   * Routes that were already over `routeStartupJs` when the check came in, by route file under
   * `src/routes/`, each with a ceiling just above its size then. The check fails when such a route
   * grows past its ceiling, so the debt can only shrink. Remove an entry once its route fits.
   */
  routeCeilings: Readonly<Record<string, number>>;
}

export const BUDGETS: Budgets = {
  coldEntryJs: 150_000,
  firstViewCss: 50_000,
  routeStartupJs: 50_000,
  routeCeilings: {
    // The chat's own UI: the eve client, AI Elements and @pierre/words (212 kB on 2026-11-28).
    "_authed/_workspace/chats/$chatId.lazy.tsx": 220_000,
  },
};

const STATIC_IMPORT = /(?:^|[;}\s])import\s*(?:[\w$*{}\s,]+from\s*)?["'](\.\/[^"']+\.js)["']/g;
const DYNAMIC_IMPORT = /\bimport\(\s*["'](\.\/[^"']+\.js)["']\s*\)/g;
const SCRIPT_SRC = /<script[^>]+src="\.?\/?([^"]+\.js)"/g;

const STYLESHEET_HREF =
  /<link[^>]+rel="stylesheet"[^>]+href="\.?\/?([^"]+\.css)"|<link[^>]+href="\.?\/?([^"]+\.css)"[^>]+rel="stylesheet"/g;

/** A source file under `src/routes/`, as a chunk's source map names it. */
const ROUTE_SOURCE = /(?:^|[/\\])src[/\\]routes[/\\]/;

export interface RouteReport {
  /** The route's own chunk: the target of the lazy import in cold entry. */
  chunk: string;
  /** The route file under `src/routes/` the chunk was built from. */
  route: string;
  /** The chunk and its static imports that cold entry does not already load. */
  files: string[];
  /** Of `files`, the ones no other route loads: the route-specific startup JS. */
  own: string[];
  /** Brotli bytes of `own`; the budget applies to this. */
  brotli: number;
  /** Brotli bytes of `files`, shared chunks included: what a first navigation there downloads. */
  total: number;
}

export interface BudgetReport {
  js: { files: string[]; brotli: number };
  css: { files: string[]; brotli: number };
  routes: RouteReport[];
  failures: string[];
}

/** Every JS file a cold load executes before first render: entry scripts plus their static imports, each counted once. */
export interface ColdEntryFiles {
  js: string[];
  css: string[];
}

/** Built paths are `./name.js` relative to the importer; every chunk sits in one folder. */
const builtPath = (match: RegExpMatchArray) => (match[1] ?? "").slice(2);

/** `start` and every file it reaches through static imports, each once, in visit order. */
function staticClosure(start: readonly string[], read: (file: string) => string): string[] {
  const seen = new Set<string>();
  const queue = [...start];

  for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
    if (!file || seen.has(file)) continue;

    seen.add(file);

    for (const match of read(file).matchAll(STATIC_IMPORT)) queue.push(builtPath(match));
  }

  return [...seen];
}

export function coldEntryFiles(html: string, read: (file: string) => string): ColdEntryFiles {
  const js = staticClosure(
    [...html.matchAll(SCRIPT_SRC)].map((match) => match[1] ?? ""),
    read,
  );

  const css = [...html.matchAll(STYLESHEET_HREF)].map((match) => match[1] ?? match[2] ?? "");

  return { js, css: css.filter(Boolean) };
}

/** The part of a source map the check reads: the source files the chunk was built from. */
const decodeSourceMap = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ sources: Schema.Array(Schema.NullOr(Schema.String)) })),
);

/**
 * The route file a chunk holds, under `src/routes/`: its linked source map (`<chunk>.map`; the
 * build writes one per chunk) names it. Null for a chunk with no readable map or no route file.
 */
export function routeSourceOf(file: string, read: (file: string) => string): string | null {
  let text: string;

  try {
    text = read(`${file}.map`);
  } catch {
    return null;
  }

  return Option.match(decodeSourceMap(text), {
    onNone: () => null,
    onSome: (map) => {
      for (const source of map.sources) {
        const match = source === null ? null : ROUTE_SOURCE.exec(source);

        if (source !== null && match) return source.slice(match.index + match[0].length);
      }

      return null;
    },
  });
}

/**
 * Route-specific startup JS (AGENTS: 50 kB Brotli per route). A route split with a `.lazy.tsx`
 * file is a chunk that cold entry loads with a dynamic `import()` when the router goes there.
 * - **Startup files** (`files`): that chunk and every chunk it reaches through static imports,
 *   less what cold entry already loaded.
 * - **Route-specific** (`own`): the startup files that no other route loads. Chunks that several
 *   routes share (the UI kit, Effect, TanStack DB) are already loaded after the first navigation,
 *   so they are not specific to any route; cold entry's budget and `total` show them.
 * - **Not counted:** what the route loads later through its own dynamic imports (a
 *   `preloadable()` editor or canvas, a tool loaded on demand), and dynamic imports in cold entry
 *   that hold no route file (`preloadable()` components such as ⌘K).
 */
export function routeStartupFiles(
  html: string,
  read: (file: string) => string,
  routeOf: (file: string) => string | null = (file) => routeSourceOf(file, read),
): { chunk: string; route: string; files: string[]; own: string[] }[] {
  const cold = coldEntryFiles(html, read).js;
  const loaded = new Set(cold);
  const chunks = new Map<string, string>();

  for (const file of cold)
    for (const match of read(file).matchAll(DYNAMIC_IMPORT)) {
      const chunk = builtPath(match);
      const route = loaded.has(chunk) ? null : routeOf(chunk);

      if (route !== null) chunks.set(chunk, route);
    }

  const routes = [...chunks].map(([chunk, route]) => ({
    chunk,
    route,
    files: staticClosure([chunk], read).filter((file) => !loaded.has(file)),
  }));

  const users = new Map<string, number>();

  for (const route of routes)
    for (const file of route.files) users.set(file, (users.get(file) ?? 0) + 1);

  return routes.map((route) =>
    Object.assign(route, { own: route.files.filter((file) => users.get(file) === 1) }),
  );
}

export function checkBudgets(
  html: string,
  read: (file: string) => string,
  budgets: Budgets = BUDGETS,
  routeOf?: (file: string) => string | null,
): BudgetReport {
  const files = coldEntryFiles(html, read);

  const size = (list: string[]) =>
    list.reduce((sum, file) => sum + brotliCompressSync(read(file)).byteLength, 0);

  const js = { files: files.js, brotli: size(files.js) };
  const css = { files: files.css, brotli: size(files.css) };

  const routes: RouteReport[] = routeStartupFiles(html, read, routeOf).map((route) =>
    Object.assign(route, { brotli: size(route.own), total: size(route.files) }),
  );

  const failures: string[] = [];

  if (js.brotli > budgets.coldEntryJs)
    failures.push(`cold-entry JS ${js.brotli} B > ${budgets.coldEntryJs} B`);

  if (css.brotli > budgets.firstViewCss)
    failures.push(`first-view CSS ${css.brotli} B > ${budgets.firstViewCss} B`);

  for (const route of routes) {
    const limit = budgets.routeCeilings[route.route] ?? budgets.routeStartupJs;

    if (route.brotli > limit)
      failures.push(
        `route startup JS ${route.route} (${route.chunk}) ${route.brotli} B > ${limit} B`,
      );
  }

  return { js, css, routes, failures };
}
