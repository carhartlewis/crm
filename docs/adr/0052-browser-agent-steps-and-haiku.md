# 0052: The agent browses in batched steps that return the page, on Claude Haiku 5.5

**Status:** accepted (2026-12). Its model choice is superseded by [0060](0060-chat-agent-on-sonnet.md): the agent runs on Claude Sonnet 5.5. Amended by [0058](0058-evidence-captures-and-browser-sign-ins.md):
a `capture` step, which the worker runs itself and the tool uploads, answers with a capture id.
Superseded in part by [0065](0065-the-pane-shows-what-the-agent-does.md): a tab step refreshes
the agent's tab inside the call.

## Context

The chat agent was slow in the browser, and most of the time went to its own decisions, not
the transport. ADRs 0043–0049 brought one action's round trip down to tens of milliseconds;
a model step takes seconds. Each step was one agent-browser command that answered only with
its own output, so every action needed another step to look at the page. Every failure came back
as "Browser action failed. Refresh the page and try again", so the agent guessed, reloaded and
lost its refs. The first browser call also loaded a skill, which cost one more step. GLM 5.3
Fast, the chat model, deliberated over each of these steps.

T3 Code's browser feels fast for the same reasons in reverse: small, definite results, waits
built into actions, real errors, and short rules (`status` then `open`, prefer locators, switch
after two failures) for frontier models that can script several calls at once.

## Decision

- **Steps.** The `browser` tool takes `steps`: up to ten agent-browser commands, run in order
  by the sandbox worker in one call, stopping at the first that fails. A call's permission is
  decided over all its steps: in Manual one change asks, in Plan one change refuses. The cursor
  waits for the first pointer step only; later steps of the call don't pause for it.
- **The page comes back.** When a call changed the page (open, click, press, select, check,
  back, tab, `find … click`…) and doesn't end by reading it, the answer ends with
  `snapshot -c`: URL, text and controls with refs, inside agent-browser's content boundaries,
  cut to 15,000 characters. A failed call shows the page too. Before reading, the worker waits
  for the network to go quiet, up to 1.5 s; a page still busy is marked so the agent waits
  instead of acting again (a slow form answer would otherwise look like a form that wasn't sent).
- **Real errors.** The agent's steps run agent-browser without `--json`, and a failure returns
  its own reason ("Unknown ref: e9", "Element @e2 cannot be filled"). The person's pane keeps
  the plain message.
- **No skill.** The browser guide is the tool's description, with T3-style rules: open a URL
  you can predict, use only the latest refs, act on the first control that fits, change route
  after two failures.
- **Model.** The chat agent runs on `anthropic/claude-haiku-5.5` at low reasoning. It reads
  images and PDFs, so the switch on attachments is gone (the workflows editor agent keeps
  `pickModel`). Research and other agent steps of workflows run on it too, as `crm` sessions.
- **Plumbing.** A running browser costs `ensureBrowser` one Redis round trip (registration,
  desktop and view read together); the sandbox is read only to start one. A command subscribes
  and queues at once and makes its first read after the wake. The worker skips its background
  tab refresh while the agent's commands run. The worker reports its code version; a browser
  started by other code is restarted, so a deploy never sends steps to a worker that would run
  only the first. In native mode the agent's steps wait (up to 20 s) until agent-browser is
  attached to the desktop's browser: a step before then started a browser of its own in the
  sandbox, which the attach closed mid-command.

## Consequences

- A form fill and submit is one call, and the agent sees the result without asking: about two
  calls for what took six or seven.
- A page-changing call takes up to 1.5 s longer, all of it on pages that never go quiet, in
  exchange for a model step.
- Results are longer: a full compact snapshot after each page change. The 15,000-character cut
  and `snapshot -s` keep large pages in check.
- A deploy restarts running chat browsers once (tabs close; the profile and sign-ins stay).
- Haiku costs more per token than GLM 5.3 Fast, including for workflow research runs.
- `apps/agent/agents/crm/evals/browser-sign-up.eval.ts` measures calls and time for a sign-up
  form (`CRM_EVAL_BROWSER=1`, local sandbox). Model against tool time per step is in
  `eve traces <conversation id>`. Measured locally on Docker (2026-12-02, three runs): two
  browser calls each (open, then fill, fill and click), 9.6–11.1 s per turn. Model calls took
  0.9–1.6 s, the batched fill-and-submit 0.7 s including the settle and page; about 5 s was the
  first call starting the sandbox browser, which a prewarmed browser would remove.
- Haiku still often ends a call with its own `snapshot`. A read right after a change in the same
  call waits for the change to land too, so that costs nothing but a duplicate.
