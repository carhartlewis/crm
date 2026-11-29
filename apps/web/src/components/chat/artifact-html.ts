import { Parser } from "htmlparser2";

// Rebuild passive markup. Authored styles stay inside the frame. Navigation, forms,
// script execution and external requests are unavailable in the preview.
const tags = new Set(
  "html body style main header footer nav section article aside div span h1 h2 h3 h4 h5 h6 p br strong em b i small sub sup pre code blockquote ul ol li dl dt dd hr figure figcaption table caption thead tbody tfoot tr td th img a button details summary svg path g rect circle ellipse line polyline polygon".split(
    " ",
  ),
);

const attrs = new Set([
  "class",
  "id",
  "style",
  "title",
  "alt",
  "width",
  "height",
  "dir",
  "lang",
  "colspan",
  "rowspan",
]);

const vectorTags = new Set("svg path g rect circle ellipse line polyline polygon".split(" "));

const vectorAttrs = new Set(
  "viewbox role aria-label aria-hidden preserveaspectratio d fill fill-rule fill-opacity clip-rule stroke stroke-width stroke-linecap stroke-linejoin stroke-opacity transform opacity x y x1 x2 y1 y2 rx ry r cx cy points".split(
    " ",
  ),
);

const skip = new Set([
  "script",
  "iframe",
  "object",
  "template",
  "textarea",
  "title",
  "noscript",
  "foreignobject",
]);

const voidTags = new Set(["br", "hr", "img"]);

const escape = (s: string) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

export function staticHtml(source: string, brand?: { name: string; logo: string | null }) {
  // Only the workspace directory can supply a remote image to this offline preview.
  const cached = brand?.logo && URL.canParse(brand.logo) ? new URL(brand.logo) : null;

  const logo =
    cached && /^https?:$/.test(cached.protocol) && !/[;'\s]/.test(cached.href) ? cached.href : "";

  const brandName = brand?.name.trim().toLowerCase();
  const imagePolicy = logo ? "data: " + escape(logo.split(/[?#]/)[0] ?? "") : "data:";

  const out = [
    '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src ' +
      imagePolicy +
      "; font-src data:; base-uri 'none'; form-action 'none'\"><style>html{background:white;color:black}</style>",
  ];

  let hidden = 0;
  let css = false;

  const parser = new Parser({
    onopentag(tag, attributes) {
      if (skip.has(tag)) hidden++;

      if (hidden || !tags.has(tag)) return;
      css = tag === "style";

      if (tag === "img") {
        const imageSrc = attributes["src"] ?? "";
        const label = (attributes["alt"] ?? "").trim().toLowerCase();

        const embedded = /^data:image\/(png|gif|jpeg|webp|avif|svg\+xml)(?:;[^,]*)?,/i.test(
          imageSrc,
        );

        if (
          !embedded &&
          logo &&
          brandName &&
          [brandName, brandName + " logo", "logo for " + brandName].includes(label)
        )
          attributes["src"] = logo;
        else if (!embedded) return;
      }

      out.push("<" + tag);

      for (const [key, value] of Object.entries(attributes)) {
        if (
          attrs.has(key) ||
          (vectorTags.has(tag) && vectorAttrs.has(key)) ||
          (tag === "a" &&
            key === "href" &&
            (/^#[^\s]*$/.test(value) ||
              (/^(https:\/\/|mailto:)/i.test(value) && URL.canParse(value)))) ||
          (key === "src" && tag === "img" && (value === logo || /^data:image\//i.test(value)))
        )
          out.push(" " + key + '="' + escape(value) + '"');
      }

      out.push(">");
    },
    ontext(text) {
      if (!hidden) out.push(css ? text : escape(text));
    },
    onclosetag(tag) {
      if (!hidden && tags.has(tag) && !voidTags.has(tag)) out.push("</" + tag + ">");

      if (tag === "style") css = false;

      if (skip.has(tag)) hidden--;
    },
  });

  parser.end(source);
  // A standalone slide deck often disables document scrolling and moves it in JavaScript.
  // The passive preview uses the browser’s own scroll surface.
  out.push(
    "<style>html{overflow-y:auto!important;overscroll-behavior-y:contain}body{height:auto!important;min-height:100%;max-height:none!important;overflow:visible!important}html{scroll-behavior:auto!important}html::-webkit-scrollbar:vertical{width:0!important}::-webkit-scrollbar{display:block!important;width:10px;height:10px}::-webkit-scrollbar-track,::-webkit-scrollbar-corner{background:transparent}::-webkit-scrollbar-thumb{border:2px solid transparent;border-radius:999px;background:color-mix(in srgb,currentColor 30%,transparent) padding-box}img,video{max-width:100%;height:auto}</style>",
  );

  return out.join("");
}
