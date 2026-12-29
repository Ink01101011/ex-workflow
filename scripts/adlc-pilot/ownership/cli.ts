/**
 * check                                 hold the scenarios to their rules
 * score <scenario-id> <transcript.json> score one run
 */
import { readFileSync } from "node:fs";
import { scenarioFaults } from "./check-scenarios.ts";
import { SCENARIOS } from "./scenarios/index.ts";
import { scoreRun } from "./score.ts";

const [command, id, file] = process.argv.slice(2);
if (command === "check") {
  const faults = SCENARIOS.flatMap((s) => scenarioFaults(s).map((f) => `${s.id}: ${f}`));
  console.log(faults.length === 0 ? `${SCENARIOS.length} scenarios fit` : faults.join("\n"));
  process.exitCode = faults.length === 0 ? 0 : 1;
} else if (command === "score" && file !== undefined) {
  const scenario = SCENARIOS.find((s) => s.id === id);
  if (!scenario) throw new Error(`no scenario "${id}"`);
  console.log(JSON.stringify(scoreRun(scenario, JSON.parse(readFileSync(file, "utf8"))), null, 2));
} else {
  console.error("usage: cli.ts check | score <scenario-id> <transcript.json>");
  process.exitCode = 2;
}
