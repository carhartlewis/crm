import type { BunPlugin } from "bun";
import { dirname, resolve } from "node:path";

const PREFIX = "worker:";

/**
 * `import url from "worker:./file.ts"` builds the file as its own worker script and resolves to
 * that script's URL, for `new Worker(url, { type: "module" })`. Bun bundles neither
 * `new Worker(new URL(...))` nor workers in HTML builds, so the plugin does it: the worker is a
 * hashed asset beside the chunks, outside cold entry. A nested `Bun.build` inside a plugin
 * hangs, so the worker builds in a child process. The dev server rebuilds it when its importer
 * changes, not when only the worker's own imports do.
 */
export function workerPlugin(minify: boolean): BunPlugin {
  return {
    name: "worker",
    setup(build) {
      build.onResolve({ filter: /^worker:/ }, (args) => ({
        // A .js path, so the emitted asset is named and served as JavaScript.
        path: `${resolve(dirname(args.importer), args.path.slice(PREFIX.length)).replace(/\.ts$/, "")}.js`,
        namespace: "worker",
      }));

      build.onLoad({ filter: /.*/, namespace: "worker" }, async (args) => {
        const entry = args.path.replace(/\.js$/, ".ts");

        const child = Bun.spawn(
          [
            process.execPath,
            "build",
            entry,
            "--target=browser",
            "--format=esm",
            ...(minify ? ["--minify"] : []),
          ],
          { stdout: "pipe", stderr: "pipe" },
        );

        const [code, errors, status] = await Promise.all([
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
          child.exited,
        ]);

        if (status !== 0) throw new Error(`worker build failed for ${entry}:\n${errors}`);

        return { contents: code, loader: "file" };
      });
    },
  };
}

// Dev server entry (bunfig.toml `[serve.static] plugins` loads each module's default export).
export default workerPlugin(false);
