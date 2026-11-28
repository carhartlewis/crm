import { createCn } from "cn/config";

/**
 * Class merging with the app's type scale (`--text-*` in globals.css). Without it, the merge sees
 * `text-label` as a colour, and a later `text-muted-foreground` drops the size.
 */
export const cn = createCn({
  extend: {
    classGroups: {
      "font-size": [{ text: ["title", "heading-20", "heading-16", "body", "label", "caption"] }],
    },
  },
});
