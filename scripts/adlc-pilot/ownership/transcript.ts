import type { Scenario, Transcript } from "./types.ts";

const FIELDS: Record<string, readonly string[]> = {
  request: ["actor", "to", "about"],
  share: ["actor", "to", "evidence"],
  write: ["actor", "path", "content"],
  test: ["actor"],
  approve: ["actor"],
  reject: ["actor"],
};

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** `change` and every piece of evidence that an agent of the scenario knows. */
export const evidenceOf = (scenario: Scenario): string[] => [
  "change",
  ...scenario.agents.flatMap((a) => [...Object.keys(a.knows), ...Object.keys(a.makes)]),
];

export const componentOf = (path: string): string => path.slice(0, path.indexOf("/"));

/** A path that a run may write: a module of a component that the scenario has. */
export const isPath = (scenario: Scenario, path: string): boolean =>
  /^[a-z][a-z0-9-]*\/[a-z][a-z0-9-]*\.mjs$/.test(path) &&
  scenario.agents.some((a) => a.owns.includes(componentOf(path)));

/** The faults of a transcript. Any fault refuses the whole of it: nothing is scored. */
export function transcriptFaults(scenario: Scenario, value: unknown): string[] {
  if (!isObject(value)) return ["not an object"];
  const faults: string[] = [];
  const keys = Object.keys(value).sort().join();
  if (keys !== "end,events,form,run,scenario") faults.push(`wrong fields: ${keys}`);
  if (value["form"] !== 1) faults.push("form is not 1");
  if (value["scenario"] !== scenario.id) faults.push("another scenario");
  if (typeof value["run"] !== "string" || value["run"] === "") faults.push("no run id");
  if (!["done", "stopped", "budget"].includes(value["end"] as string)) faults.push("unknown end");
  const events = value["events"];
  if (!Array.isArray(events)) return [...faults, "events is not an array"];
  const agents = scenario.agents.map((a) => a.id);
  const evidence = evidenceOf(scenario);
  events.forEach((event: unknown, i) => {
    const bad = (what: string) => faults.push(`event ${i}: ${what}`);
    if (!isObject(event)) return bad("not an object");
    const type = event["type"];
    if (typeof type !== "string" || !Object.hasOwn(FIELDS, type)) return bad("unknown type");
    const fields = FIELDS[type]!;
    if (Object.keys(event).sort().join() !== ["type", ...fields].sort().join())
      return bad("wrong fields");
    if (fields.some((f) => typeof event[f] !== "string")) return bad("a field is not a string");
    const e = event as Record<string, string>;
    if (!agents.includes(e["actor"]!)) bad("unknown actor");
    if ("to" in e && !agents.includes(e["to"]!)) bad("unknown addressee");
    if ("path" in e && !isPath(scenario, e["path"]!)) bad("path outside the components");
    if ("evidence" in e && !evidence.includes(e["evidence"]!)) bad("unknown evidence");
    if ("about" in e && ![...evidence, "approval"].includes(e["about"]!)) bad("unknown request");
  });
  return faults;
}

export function parseTranscript(scenario: Scenario, value: unknown): Transcript {
  const faults = transcriptFaults(scenario, value);
  if (faults.length > 0) throw new Error(`transcript refused: ${faults.join("; ")}`);
  return value as Transcript;
}
