import { Effect, Schema } from "effect";
import { type AgentTool, answer, refuse, tool } from "./agent-tool.ts";
import type { ToolWeb } from "./web-adapter.ts";

/** context.dev, for any company or page on the web (ADR 0018). */
export function webTools(web: ToolWeb): AgentTool[] {
  return [
    tool(
      {
        name: "lookup_company",
        description:
          "Look up any company on the web: full brand profile, logos, colors, social profiles and company details. Set includeStyleguide to retrieve the website design system, font files and component CSS. Pass its website domain (best), its name, or a work email at it. Use it to research a company, such as a vendor, before you add it to Comp AI.",
        readOnly: true,
        input: Schema.Struct({
          includeStyleguide: Schema.optional(Schema.Boolean),
          domain: Schema.optional(Schema.String).annotate({ description: "Such as acme.com." }),
          name: Schema.optional(Schema.String).annotate({ description: "3 to 30 characters." }),
          email: Schema.optional(Schema.String).annotate({ description: "A work email." }),
        }),
      },
      (input) => {
        const query = input.domain
          ? { domain: input.domain }
          : input.name
            ? { name: input.name }
            : input.email
              ? { email: input.email }
              : null;

        if (!query) return Effect.succeed(refuse("Pass a domain, a name or a work email."));

        return web
          .lookup(query, input.includeStyleguide)
          .pipe(
            Effect.map((profile) =>
              profile ? answer(profile) : refuse("No company profile was found for that."),
            ),
          );
      },
    ),
    tool(
      {
        name: "read_web_page",
        description:
          "Read one web page as clean Markdown (it is rendered first, so pages that need JavaScript work too): a company's pricing, about, careers or blog page, a news article, a document. Long pages are cut.",
        readOnly: true,
        input: Schema.Struct({
          url: Schema.String.annotate({ description: "The full http(s) URL." }),
        }),
      },
      (input) =>
        web
          .readPage(input.url)
          .pipe(
            Effect.map((markdown) =>
              markdown
                ? answer({ url: input.url, markdown })
                : refuse("The page couldn't be read. Check the URL, or try another page."),
            ),
          ),
    ),
  ];
}
