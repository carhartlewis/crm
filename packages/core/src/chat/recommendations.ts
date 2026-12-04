/** The visible subject of a composer. Detail is a short presentation summary such as the selected workflow step. */
export interface ComposerContext {
  kind: string;
  id: string;
  name: string;
  detail?: string | undefined;
}

export interface ComposerFramework {
  id: string;
  key: string;
  name: string;
}

/** Match whole names and catalog keys anywhere in a question, including “SOC2” and “SOC-2”. */
function frameworkWords(text: string) {
  return (text.toLowerCase().match(/[a-z]+|[0-9]+/g) ?? []).join(" ");
}

export function mentionedFramework(draft: string, frameworks: readonly ComposerFramework[]) {
  const words = ` ${frameworkWords(draft)} `;

  return frameworks.find((framework) =>
    [framework.name, framework.key].some((alias) => words.includes(` ${frameworkWords(alias)} `)),
  );
}

export function composerPrompts(context?: ComposerContext | null): string[] {
  const subject = context?.name || `this ${context?.kind ?? "chat"}`;

  switch (context?.kind) {
    case "framework":
      return [
        `Assess our ${subject} readiness`,
        `Show the evidence we still need for ${subject}`,
        `Draft a plan for meeting ${subject} requirements`,
      ];
    case "workflow":
      return [
        `Explain what starts ${subject}`,
        `Summarize the steps in ${subject}`,
        context.detail
          ? `Review the step “${context.detail}” in ${subject}`
          : `Help me test ${subject}`,
      ];
    case "check":
      return [
        `Explain what ${subject} checks`,
        `Summarize the latest run of ${subject}`,
        `Draft a follow-up step after ${subject}`,
      ];
    case "person":
      return [
        `Summarize the checks for ${subject}`,
        `Which checks are due for ${subject}?`,
        `Review the policy acknowledgements for ${subject}`,
      ];
    case "policy":
      return [
        `Summarize ${subject}`,
        `Which controls does ${subject} cover?`,
        `Draft review questions for ${subject}`,
      ];
    case "control":
      return [
        `Summarize the evidence for ${subject}`,
        `Which requirements depend on ${subject}?`,
        `What is missing for ${subject}?`,
      ];
    case "vendor":
      return [
        `Review the latest report for ${subject}`,
        `Summarize the risks linked to ${subject}`,
        `Draft review questions for ${subject}`,
      ];
    case "risk":
      return [
        `Summarize the treatment for ${subject}`,
        `Which controls cover ${subject}?`,
        `Review the acceptance of ${subject}`,
      ];
    default:
      return [
        "Summarize outstanding compliance tasks",
        "Review vendors that need attention",
        "Draft a policy update",
        "Find controls with missing evidence",
        "Summarize the highest priority risks",
      ];
  }
}

/** Local topic matches use domain words so filler such as “can you” never opens the list. */
const topics = new Set(
  "access audit check compliance control department device evidence finding framework policy acknowledgement readiness report requirement review risk run signature spend step task trigger vendor workflow".split(
    " ",
  ),
);

const topicAliases = new Map([
  ["supplier", "vendor"],
  ["proof", "evidence"],
  ["procedure", "policy"],
  ["summarise", "summarize"],
  ["summary", "summarize"],
  ["recap", "summarize"],
  ["todo", "task"],
  ["hazard", "risk"],
]);

function topicWords(text: string) {
  return (text.toLowerCase().match(/[a-z]+/g) ?? []).map((word) => {
    const singular = word.replace(/ies$/, "y").replace(/s$/, "");

    return topicAliases.get(singular) ?? singular;
  });
}

export function localComposerPrompts(
  prompts: readonly string[],
  draft: string,
  frameworkMentioned: boolean,
) {
  const prefix = draft.trim().toLowerCase();

  if (prefix.length < 2) return [];
  const words = topicWords(prefix);
  const requested = new Set(words.filter((word) => topics.has(word) || word === "summarize"));
  // Complete the word at the caret only. "ven" can become "vendor", but "event" cannot.
  const fragment = /[a-z]{3,}$/i.exec(draft)?.[0].toLowerCase();

  return prompts
    .flatMap((prompt) => {
      const label = prompt.toLowerCase();

      if (label === prefix) return [];
      const candidates = topicWords(label);
      const hits = candidates.filter((word) => requested.has(word)).length;

      const partial =
        fragment && candidates.some((word) => topics.has(word) && word.startsWith(fragment));

      const score =
        Number(label.startsWith(prefix)) * 100 +
        hits * 4 +
        Number(Boolean(partial)) * 2 +
        Number(frameworkMentioned);

      return score > 0 ? [{ prompt, score }] : [];
    })
    .toSorted((a, b) => b.score - a.score)
    .map((match) => match.prompt);
}
