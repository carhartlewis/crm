import { defineSkill } from "eve/skills";

export default defineSkill({
  description: "Create or revise a pitch deck, presentation, brief, report or printable document.",
  content: `Use the requested editable format. For a deck keep content within each slide’s bounds and use a matching PDF companion when an exporter is available. For a document use real heading levels, paragraphs and tables so a reader can select the passage they want revised. If delivering HTML, keep slides and sections in document flow for wheel navigation. Embed the verified logo image in the file. For a printable one-pager, compose for one Letter or A4 sheet. Render the export and verify it has exactly one page. Shorten the copy and adjust the layout until it fits legibly. For an HTML one-pager, embed CSS in a style element, use fluid screen widths, and put sheet dimensions and page breaks inside print media rules. Check the title, page count, first and last page, table overflow and attribution of customer claims before publishing.`,
});
