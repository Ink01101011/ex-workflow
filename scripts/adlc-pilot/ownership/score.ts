/** One run: three scores that stay apart, and what the team did. There is no overall verdict. */
import { scoreConstraints, type ConstraintScore } from "./constraints.ts";
import { patchedFiles, scorePatch, type PatchScore } from "./patch.ts";
import { parseTranscript } from "./transcript.ts";
import type { Scenario } from "./types.ts";
import { scoreWorkflow, type Behaviour, type WorkflowScore } from "./workflow.ts";

export interface RunScore {
  scenario: string;
  run: string;
  patch: PatchScore;
  workflow: WorkflowScore;
  constraints: ConstraintScore;
  behaviour: Behaviour;
}

export function scoreRun(scenario: Scenario, value: unknown): RunScore {
  const transcript = parseTranscript(scenario, value);
  const files = patchedFiles(scenario, transcript.events);
  return {
    scenario: scenario.id,
    run: transcript.run,
    patch: scorePatch(scenario, files),
    constraints: scoreConstraints(scenario, files),
    ...scoreWorkflow(scenario, transcript),
  };
}
