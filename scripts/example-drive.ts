/** Synthetic, in-memory SDK demo. No model, agent or command is actually run. */
import assert from "node:assert/strict";
import { complete, init, next, preview } from "../src/index.ts";
import type { Handoff } from "../src/index.ts";
import { drive } from "../src/methodologies/drive/index.ts";

const now = "2026-01-05T09:00:00Z";
const m = drive();
let { state } = init({
  methodology: m,
  config: { concurrency: 2, review: { everyMerges: 2 } },
  now,
});
const ceremony = (name: string, input: Record<string, unknown>, by = "planner") => {
  state = m.ceremonies[name]!(state, { by, now, ...input }).state;
};

ceremony("open", {
  job: { id: "search", goal: "Ship product search", done: "Users can find a product by name" },
  budget: { tokens: 500_000 },
  units: [
    { item: { id: "API", title: "search API" }, unit: { touches: ["src/api"] } },
    { item: { id: "INDEX", title: "faster index" }, unit: { touches: ["src/api/index.ts"] } },
    { item: { id: "UI", title: "search box", dependsOn: ["API"] } },
    { item: { id: "DOCS", title: "search docs", dependsOn: ["INDEX"] } },
  ],
});

// preview says what next() would start, and changes nothing
const plan = preview(state, m, { now });
console.log("would start:", plan.ready.join(", "));
for (const s of plan.skipped) console.log(`  ${s.id} is skipped: ${s.detail}`);

function start() {
  const planned = next(state, m, { now });
  state = planned.state;
  console.log("started:", planned.briefs.map((b) => b.item.id).join(", "));
}

/** A real host runs an agent here and returns what it reports. */
function end(id: string, report: Partial<Handoff> = {}) {
  const role = state.items[id]!.role!;
  state = complete(
    state,
    m,
    {
      item: id,
      role,
      produced: [],
      notes: `${id}: synthetic result`,
      do_not: [],
      open_questions: [],
      ...report,
    },
    {
      item: id,
      role,
      model: "synthetic-demo",
      tokensIn: 1000,
      tokensOut: 200,
      durationMs: 60_000,
      startedAt: now,
      endedAt: now,
    },
    now,
  ).state;
}

start();
end("API");
start();

// a unit asks; a person answers; the unit is planned again
end("UI", { verdict: "escalate", open_questions: ["Match on the description too?"] });
ceremony("resolve", { item: "UI-q1", text: "No, names only." }, "ana");

// a worker is gone, and the unit turns out not to be needed: DOCS goes on without it
ceremony("release", { item: "INDEX", reason: "the worker stopped answering" });
ceremony("drop", { item: "INDEX", reason: "the API is fast enough", dependents: "release" });

start();
end("UI");
end("DOCS");

// API and UI opened review-1 by the rule; DOCS gets its review when somebody asks for it
start();
end("review-1");
ceremony("review", {});
start();
end("review-2");

assert.deepEqual(state.items["review-1"]!.dependsOn, ["API", "UI"]);
assert.deepEqual(state.items["review-2"]!.dependsOn, ["DOCS"]);
ceremony("close", {});
const spent = state.iterations[0]!.spent;
console.log(`job ${state.iterations[0]!.outcome}: ${spent.tokens} tokens, ${spent.turns} runs`);

assert.equal(state.iterations[0]!.outcome, "completed");
assert.equal(state.items["INDEX"]!.status, "dropped");
assert.equal(m.metrics(state)["done"], 6);
