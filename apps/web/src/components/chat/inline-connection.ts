import { Schema } from "effect";
import { Node } from "@tiptap/core";

export const InlineConnection = Node.create({
  name: "connectionMention",
  group: "inline",
  inline: true,
  atom: true,
  selectable: false,
  addAttributes() {
    return {
      id: { default: "" },
      name: { default: "" },
      logo: { default: null },
      key: { default: "" },
    };
  },
  renderText({ node }) {
    return `@${node.attrs.name}`;
  },
  renderHTML({ node }) {
    const { name, logo } = node.attrs;

    return [
      "span",
      { class: "composer-mention", contenteditable: "false" },
      ...(logo ? [["img", { src: logo, alt: "", width: 14, height: 14 }]] : []),
      String(name),
    ];
  },
});

const inline = Schema.Union([
  Schema.Struct({ type: Schema.Literal("text"), text: Schema.String }),
  Schema.Struct({ type: Schema.Literal("hardBreak") }),
  Schema.Struct({
    type: Schema.Literal("connectionMention"),
    attrs: Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      key: Schema.String,
      logo: Schema.NullOr(Schema.String),
    }),
  }),
]);

export const parseRichDraft = Schema.decodeUnknownSync(
  Schema.Struct({
    text: Schema.String,
    doc: Schema.Struct({
      type: Schema.Literal("doc"),
      content: Schema.Array(
        Schema.Struct({
          type: Schema.Literal("paragraph"),
          content: Schema.optional(Schema.Array(inline)),
        }),
      ),
    }),
  }),
);
