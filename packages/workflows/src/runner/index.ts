/**
 * The sandbox runner for code steps (spec 5.2). The engine writes RUNNER_SOURCE to
 * /opt/comp/runner.ts in the sandbox, writes the step's code and in.json beside it, and runs
 * `bun /opt/comp/runner.ts <step module> in.json out.json`. out.json holds a RunnerEnvelope.
 */
export * from "./constants.ts";

export { RUNNER_SOURCE } from "./runner-source.generated.ts";
