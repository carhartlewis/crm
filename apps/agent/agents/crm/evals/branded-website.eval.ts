import { defineEval } from "eve/evals";

export default defineEval({
  description:
    "A member receives an editable, saved website and a preview grounded in their brand.",
  async test(t) {
    await t.send(
      "Build a small public homepage for Juniper Studio. Our supplied brand uses forest green #164734 and ivory #fffbea, a serif headline, and a text wordmark. Add an in-page link to our services and a mailto link to hello@example.org. Deliver the website and its preview.",
    );
    t.succeeded();
    t.calledSkill("artifact-page");
    t.calledSkill("website-engineering");
    t.calledTool("save_website_source");
    t.calledTool("publish_artifact");
  },
});
