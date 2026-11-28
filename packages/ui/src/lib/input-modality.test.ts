import { describe, expect, test } from "bun:test";
import { type ModalityRoot, modalityMarker } from "./input-modality";

describe("input modality marker", () => {
  test("a key marks keyboard, a pointer marks pointer", () => {
    const root: ModalityRoot = { dataset: {} };
    const marker = modalityMarker(root);

    marker.keydown({ key: "b" });
    expect(root.dataset.modality).toBe("keyboard");

    marker.pointer();
    expect(root.dataset.modality).toBe("pointer");
  });

  test("a modifier held for a click does not count as keyboard", () => {
    const root: ModalityRoot = { dataset: {} };
    const marker = modalityMarker(root);

    marker.pointer();
    marker.keydown({ key: "Meta" });
    marker.keydown({ key: "Shift" });

    expect(root.dataset.modality).toBe("pointer");
  });

  test("writes only when the modality changes", () => {
    let writes = 0;
    const dataset: Record<string, string | undefined> = {};

    const root: ModalityRoot = {
      dataset: new Proxy(dataset, {
        set(target, key, value) {
          writes += 1;

          return Reflect.set(target, key, value);
        },
      }),
    };

    const marker = modalityMarker(root);

    marker.pointer();
    marker.pointer();
    marker.pointer();

    expect(writes).toBe(1);
  });
});
