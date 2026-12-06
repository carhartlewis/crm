/**
 * Local Oxlint rules (loaded from .oxlintrc.json `jsPlugins`; Node strips the types).
 *
 * comp/no-direct-effect: no `useEffect` / `useLayoutEffect` / `useInsertionEffect` from React,
 * whether imported by name or reached through a namespace/default import (`React.useEffect`).
 * See the `no-use-effect` skill. The one sanctioned wrapper, `useMountEffect`, disables it inline.
 * (`no-restricted-imports` with `importNames` also rejects every `import * as React`, which the
 * shadcn components use, so it can't express this.)
 *
 * comp/no-server-imports: web source never imports a server-only entry point.
 * comp/no-cross-workspace-src: no workspace imports another workspace's src/ by path.
 *
 * Effect in `apps/api/src` (ADR 0062), tests excepted:
 * comp/no-effect-run: no `Effect.run*` outside `main.ts`; a layer's `makeRunner` runs effects.
 * comp/no-error-subclass: no `class … extends Error`; failures are `Schema.TaggedError`s.
 * comp/no-gen-wrapper: no named function whose body only returns `Effect.gen(...)`; use `Effect.fn`.
 * comp/no-void-promise: no `void call()`; fork background work in a scope.
 * comp/no-wall-clock: no `Date.now()` or argument-less `new Date()` outside `platform/`; use `Clock`.
 * comp/no-await-in-domains: no `async`, `await` or `Promise` type reference in `domains/` outside
 * adapter files (`*-pg.ts`, `*-bullmq.ts`, `*-adapter.ts`).
 */

import { posix } from "node:path";

const EFFECT_HOOKS = new Set(["useEffect", "useLayoutEffect", "useInsertionEffect"]);

const MESSAGE =
  "No direct effects (no-use-effect skill): derive values during render, act in event handlers, load data in route beforeLoad/loader or useQuery, reset with `key`. For mount-time subscriptions to external systems use useMountEffect from @comp/ui/hooks/use-mount-effect.";

/** The subset of ESTree this rule reads. */
interface NamedNode {
  type: string;
  name?: string;
}

interface ImportSpecifierNode {
  type: string;
  local: NamedNode;
  imported?: NamedNode;
}

interface ImportDeclarationNode {
  source: { value?: string };
  specifiers: ImportSpecifierNode[];
}

interface MemberExpressionNode {
  object: NamedNode;
  property: NamedNode;
}

interface RuleContext {
  filename: string;
  report(descriptor: { node: object; message: string }): void;
}

const identifierName = (node: NamedNode | undefined) =>
  node?.type === "Identifier" ? node.name : undefined;

const noDirectEffect = {
  meta: {
    type: "problem",
    docs: { description: "Disallow React effect hooks; use useMountEffect" },
  },
  create(context: RuleContext) {
    const reactBindings = new Set<string>();

    return {
      ImportDeclaration(node: ImportDeclarationNode) {
        if (node.source.value !== "react") return;

        for (const specifier of node.specifiers) {
          const imported = identifierName(specifier.imported);

          if (specifier.type === "ImportSpecifier" && imported && EFFECT_HOOKS.has(imported)) {
            context.report({ node: specifier, message: MESSAGE });
          } else if (specifier.type !== "ImportSpecifier" && specifier.local.name) {
            reactBindings.add(specifier.local.name);
          }
        }
      },
      MemberExpression(node: MemberExpressionNode) {
        const object = identifierName(node.object);
        const property = identifierName(node.property);

        if (object && reactBindings.has(object) && property && EFFECT_HOOKS.has(property)) {
          context.report({ node, message: MESSAGE });
        }
      },
    };
  },
};

const SERVER_IMPORTS = new Set([
  "@comp/core/auth",
  "@comp/core/auth/mcp",
  "@comp/core/auth/agent-token",
  "@comp/core/code-storage",
  "@comp/core/db",
  "@comp/core/kv",
  "@comp/core/brand",
  "@comp/core/storage",
  "@comp/compliance/sources",
  "@comp/memory",
]);

interface SourceNode {
  source?: { value?: string };
  arguments?: { value?: string }[];
  callee?: NamedNode;
}

const noServerImports = {
  meta: {
    type: "problem",
    docs: { description: "Keep server-only workspace entry points out of the web client" },
  },
  create(context: RuleContext) {
    if (!/(?:^|\/)apps\/web\/src\//.test(context.filename)) return {};

    const check = (node: SourceNode, value: string | undefined) => {
      if (value && (SERVER_IMPORTS.has(value) || value.startsWith("@comp/memory/"))) {
        context.report({
          node,
          message: `Server-only entry point ${value} cannot be imported by the web client.`,
        });
      }
    };

    return {
      ImportDeclaration(node: SourceNode) {
        check(node, node.source?.value);
      },
      ExportNamedDeclaration(node: SourceNode) {
        check(node, node.source?.value);
      },
      ExportAllDeclaration(node: SourceNode) {
        check(node, node.source?.value);
      },
      ImportExpression(node: SourceNode) {
        check(node, node.source?.value);
      },
      CallExpression(node: SourceNode) {
        if (identifierName(node.callee) === "require") check(node, node.arguments?.[0]?.value);
      },
    };
  },
};

/** `apps/<name>` or `packages/<name>` that holds `path`, if any. */
const workspaceOf = (path: string) => /(?:^|\/)((?:apps|packages)\/[^/]+)\//.exec(path)?.[1];

const noCrossWorkspaceSource = {
  meta: {
    type: "problem",
    docs: { description: "Reach other workspaces through their package exports, never src/ paths" },
  },
  create(context: RuleContext) {
    const own = workspaceOf(context.filename);

    const check = (node: SourceNode, value: string | undefined) => {
      if (!value) return;

      let target: string | undefined;

      if (/^@comp\/[^/]+\/src(?:\/|$)/.test(value)) target = value;
      else if (own && value.startsWith(".")) {
        const resolved = posix.join(posix.dirname(context.filename.replaceAll("\\", "/")), value);
        const other = workspaceOf(resolved);

        if (other && other !== own && resolved.includes(`${other}/src`)) target = value;
      }

      if (target) {
        context.report({
          node,
          message: `Import ${target} through the workspace's package exports (workspace:* dependency), not its src/ path.`,
        });
      }
    };

    return {
      ImportDeclaration(node: SourceNode) {
        check(node, node.source?.value);
      },
      ExportNamedDeclaration(node: SourceNode) {
        check(node, node.source?.value);
      },
      ExportAllDeclaration(node: SourceNode) {
        check(node, node.source?.value);
      },
      ImportExpression(node: SourceNode) {
        check(node, node.source?.value);
      },
    };
  },
};

/** Non-test source under `apps/api/src`, optionally only below `subdirectory`. */
const apiSource = (filename: string, subdirectory = "") => {
  const path = filename.replaceAll("\\", "/");

  return (
    new RegExp(`(?:^|/)apps/api/src/${subdirectory}`).test(path) &&
    !/\.test\.tsx?$/.test(path) &&
    !/(?:^|\/)testing\.ts$/.test(path)
  );
};

interface CallNode {
  type: string;
  callee?: { type: string; object?: NamedNode; property?: NamedNode; name?: string };
  arguments?: unknown[];
}

const isMemberCall = (node: CallNode | undefined, object: string, property: RegExp) =>
  node?.type === "CallExpression" &&
  node.callee?.type === "MemberExpression" &&
  identifierName(node.callee.object) === object &&
  property.test(identifierName(node.callee.property) ?? "");

/** Any ESTree node a rule reports. */
interface ReportedNode {
  type?: string;
}

const apiRule = (
  description: string,
  applies: (filename: string) => boolean,
  visitors: (report: (node: ReportedNode) => void) => Record<string, (node: never) => void>,
  message: string,
) => ({
  meta: { type: "problem", docs: { description } },
  create(context: RuleContext) {
    if (!applies(context.filename)) return {};

    return visitors((node) => context.report({ node, message }));
  },
});

const noEffectRun = apiRule(
  "Run effects only in main.ts and tests",
  (filename) => apiSource(filename) && !/(?:^|\/)apps\/api\/src\/main\.ts$/.test(filename),
  (report) => ({
    CallExpression(node: CallNode) {
      if (isMemberCall(node, "Effect", /^run[A-Z]/)) report(node);
    },
  }),
  "No Effect.run* in the API (ADR 0062): stay in Effect, or use the owning layer's makeRunner() from platform/runtime.ts.",
);

interface ClassNode {
  superClass?: NamedNode | null;
}

const noErrorSubclass = apiRule(
  "Model failures as Schema.TaggedError",
  (filename) => apiSource(filename),
  (report) => {
    const check = (node: ClassNode) => {
      if (identifierName(node.superClass ?? undefined) === "Error") report(node);
    };

    return { ClassDeclaration: check, ClassExpression: check };
  },
  "No Error subclasses in the API (ADR 0062): define a Schema.TaggedError and return it in the error channel.",
);

interface FunctionNode {
  type: string;
  body?: { type: string; body?: { type: string; argument?: CallNode }[] } & CallNode;
  parent?: { type: string };
}

/** `Effect.gen(...)`, alone as an arrow body or as a block's only `return`. */
const onlyReturnsGen = (node: FunctionNode) => {
  const body = node.body;

  if (!body) return false;

  if (body.type === "BlockStatement") {
    const [only, ...rest] = body.body ?? [];

    return (
      rest.length === 0 &&
      only?.type === "ReturnStatement" &&
      isMemberCall(only.argument, "Effect", /^gen$/)
    );
  }

  return isMemberCall(body, "Effect", /^gen$/);
};

const NAMED_PARENTS = new Set([
  "VariableDeclarator",
  "Property",
  "PropertyDefinition",
  "MethodDefinition",
  "ExportDefaultDeclaration",
]);

const noGenWrapper = apiRule(
  "Write reusable effectful functions with Effect.fn",
  (filename) => apiSource(filename),
  (report) => {
    const check = (node: FunctionNode) => {
      const named =
        node.type === "FunctionDeclaration" || NAMED_PARENTS.has(node.parent?.type ?? "");

      if (named && onlyReturnsGen(node)) report(node);
    };

    return {
      ArrowFunctionExpression: check,
      FunctionExpression: check,
      FunctionDeclaration: check,
    };
  },
  'No function that only returns Effect.gen (ADR 0062): use Effect.fn("Service.method") or Effect.fnUntraced.',
);

interface UnaryNode {
  operator: string;
  argument?: CallNode;
}

const noVoidPromise = apiRule(
  "Own background work in a scope",
  (filename) => apiSource(filename),
  (report) => ({
    UnaryExpression(node: UnaryNode) {
      if (node.operator === "void" && node.argument?.type === "CallExpression") report(node);
    },
  }),
  "No `void call()` in the API (ADR 0062): fork the work with Effect.forkScoped or a runner's fork.",
);

const noWallClock = apiRule(
  "Read time from the Effect Clock",
  (filename) => apiSource(filename) && !/(?:^|\/)apps\/api\/src\/platform\//.test(filename),
  (report) => ({
    CallExpression(node: CallNode) {
      if (isMemberCall(node, "Date", /^now$/)) report(node);
    },
    NewExpression(node: CallNode) {
      if (
        node.callee?.type === "Identifier" &&
        node.callee.name === "Date" &&
        node.arguments?.length === 0
      )
        report(node);
    },
  }),
  "No Date.now() or new Date() in the API (ADR 0062): read Clock.currentTimeMillis or DateTime.now, or take the time as an argument.",
);

interface AsyncNode {
  async?: boolean;
}

interface TypeReferenceNode {
  typeName?: NamedNode;
}

const ADAPTER = /-(?:pg|bullmq|adapter)\.ts$/;

const noAwaitInDomains = apiRule(
  "Keep Promise code in adapter files",
  (filename) => apiSource(filename, "domains/") && !ADAPTER.test(filename),
  (report) => {
    const check = (node: AsyncNode) => {
      if (node.async) report(node);
    };

    return {
      AwaitExpression: report,
      ArrowFunctionExpression: check,
      FunctionExpression: check,
      FunctionDeclaration: check,
      TSTypeReference(node: TypeReferenceNode) {
        if (identifierName(node.typeName) === "Promise") report(node);
      },
    };
  },
  "No async, await or Promise type in domain code (ADR 0062): call Promise APIs from an adapter file (*-pg.ts, *-bullmq.ts, *-adapter.ts) through one named effect, and declare Promise-typed shapes there; ports and services return Effects.",
);

export default {
  meta: { name: "comp" },
  rules: {
    "no-direct-effect": noDirectEffect,
    "no-server-imports": noServerImports,
    "no-cross-workspace-src": noCrossWorkspaceSource,
    "no-effect-run": noEffectRun,
    "no-error-subclass": noErrorSubclass,
    "no-gen-wrapper": noGenWrapper,
    "no-void-promise": noVoidPromise,
    "no-wall-clock": noWallClock,
    "no-await-in-domains": noAwaitInDomains,
  },
};
