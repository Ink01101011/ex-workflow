// A short run of the model of the recovery protocol (C3-spec.md, section 10). The full run is
// `pnpm exec tsx scripts/model-adlc-recovery.ts`, and again with `--variant all`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runSeed } from "../scripts/model-adlc-recovery/schedule.ts";
import { LATER, mustBreak, VARIANTS } from "../scripts/model-adlc-recovery/variants.ts";
import type { LaterName, VariantName } from "../scripts/model-adlc-recovery/variants.ts";
import { WINDOWS } from "../scripts/model-adlc-recovery/world.ts";

/** A seed that catches the variant. Any change of the model can move these: take new ones from its output. */
const KNOWN: Record<VariantName | LaterName, number> = {
  "no-intent": 1,
  "no-cas": 2,
  "no-fencing": 1,
  "two-writes": 1,
  "retry-unknown": 3,
  "lease-is-life": 1,
  "absent-is-sealed": 16,
  "consume-after-start": 2,
  "consume-at-launch": 9,
  "check-without-write": 1,
  "free-unknown": 1,
  "held-ignored": 1,
  "ack-first": 2,
  "late-adds": 11,
  "dropped-question": 10,
  "left-not-asked": 11,
  "forget-is-absent": 12,
  "sealed-stays-charged": 7,
  "holds-from-answers": 62,
  "wipe-is-absent": 28,
  "table-read-first": 6,
  "moved-goes-on": 29,
  "restored-lets-go": 262,
  "lease-from-ahead": 22,
  "ahead-at-once": 376,
  "deadline-from-ahead": 906,
  "cancel-once": 12,
  "expiry-cancels": 28,
  "stops-other-hand": 35,
  "left-stops-hand": 23,
  "reject-forgotten": 118,
  "own-deadline-kept": 1873,
  "cancel-from-ahead": 665,
  "retry-from-ahead": 503,
  "revoke-refused": 28,
};

test("the right protocol holds in 400 schedules, and they meet every crash window", () => {
  const counts = new Map<string, number>();
  for (let seed = 1; seed <= 400; seed++) {
    const { steps, broken } = runSeed(seed, "right", { counts });
    assert.deepEqual(broken, [], `seed ${seed}, step ${steps}`);
  }
  assert.deepEqual(
    WINDOWS.filter((w) => !counts.has(`window: ${w}`)),
    [],
  );
});

for (const name of [...Object.keys(VARIANTS), ...Object.keys(LATER)] as (VariantName | LaterName)[])
  test(`without its guard: ${name} breaks ${mustBreak(name).join(" or ")}`, () => {
    const until = mustBreak(name);
    const { broken } = runSeed(KNOWN[name], name, { until });
    assert.ok(broken.some((b) => until.includes(b.invariant)));
    assert.deepEqual(runSeed(KNOWN[name], "right").broken, []);
  });

test("a seed names one schedule", () => {
  const trace = (seed: number) => {
    const lines: string[] = [];
    runSeed(seed, "right", { trace: lines });
    return lines;
  };
  assert.deepEqual(trace(7), trace(7));
  assert.notDeepEqual(trace(7), trace(8));
});

test("the model imports nothing but itself, and has no clock and no other randomness", () => {
  const folder = fileURLToPath(new URL("../scripts/model-adlc-recovery/", import.meta.url));
  const files = readdirSync(folder).map((f) => folder + f);
  for (const file of [...files, `${folder.slice(0, -1)}.ts`]) {
    const text = readFileSync(file, "utf8");
    for (const [, from] of text.matchAll(/from "([^"]+)"/g))
      assert.match(from!, /^\.\/(model-adlc-recovery\/)?[a-z]+\.ts$/, file);
    assert.doesNotMatch(text, /Math\.random|Date\b|performance|import\(/, file);
  }
});
