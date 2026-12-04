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

function topicWords(text: string) {
  return (text.toLowerCase().match(/[a-z]+/g) ?? []).map((word) =>
    word.replace(/ies$/, "y").replace(/s$/, ""),
  );
}

export function localComposerPrompts(
  prompts: readonly string[],
  draft: string,
  frameworkMentioned: boolean,
) {
  const prefix = draft.trim().toLowerCase();

  if (prefix.length < 2) return [];

  const words = new Set(topicWords(prefix).filter((word) => topics.has(word)));

  return prompts.filter((prompt) => {
    const label = prompt.toLowerCase();

    if (label === prefix) return false;

    return (
      frameworkMentioned ||
      label.startsWith(prefix) ||
      topicWords(label).some((word) => words.has(word))
    );
  });
}
