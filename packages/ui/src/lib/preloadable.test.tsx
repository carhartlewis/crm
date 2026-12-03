import { describe, expect, test } from "bun:test";
import { Suspense } from "react";
import { renderToReadableStream, renderToString } from "react-dom/server";
import { preloadable } from "@comp/ui/lib/preloadable";

function Greeting({ name }: { name: string }) {
  return <p>{`Hello ${name}`}</p>;
}

describe("preloadable", () => {
  test("loads the module once, however often it is preloaded", async () => {
    let loads = 0;

    const Lazy = preloadable(async () => {
      loads += 1;

      return { default: Greeting };
    });

    await Promise.all([Lazy.preload(), Lazy.preload()]);
    await Lazy.preload();

    expect(loads).toBe(1);
  });

  test("a cold render suspends and resumes on the same chunk", async () => {
    const deferred = Promise.withResolvers<{ default: typeof Greeting }>();
    let loads = 0;

    const Lazy = preloadable(() => {
      loads += 1;

      return deferred.promise;
    });

    const stream = await renderToReadableStream(
      <Suspense fallback={<p>Waiting</p>}>
        <Lazy name="Ada" />
      </Suspense>,
    );

    deferred.resolve({ default: Greeting });
    await stream.allReady;

    expect(await new Response(stream).text()).toContain("Hello Ada");
    expect(loads).toBe(1);
  });

  test("renders synchronously once preloaded", async () => {
    const Lazy = preloadable(async () => ({ default: Greeting }));

    await Lazy.preload();

    expect(renderToString(<Lazy name="Ada" />)).toContain("Hello Ada");
  });

  test("loads again after a failed load", async () => {
    let loads = 0;

    const Lazy = preloadable(async () => {
      loads += 1;

      if (loads === 1) throw new Error("chunk failed");

      return { default: Greeting };
    });

    await expect(Lazy.preload()).rejects.toThrow("chunk failed");
    await Lazy.preload();

    expect(loads).toBe(2);
    expect(renderToString(<Lazy name="Ada" />)).toContain("Hello Ada");
  });
});
