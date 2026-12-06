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

export default {
  meta: { name: "comp" },
  rules: {
    "no-direct-effect": noDirectEffect,
    "no-server-imports": noServerImports,
    "no-cross-workspace-src": noCrossWorkspaceSource,
  },
};
