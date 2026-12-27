// ADLC C3 (ex-workflow #62, docs/adlc/specs/C3-spec.md sections 4 and 17): two live runners whose clocks
// differ by a day. The one ahead takes the lease of the other, whose lease is over by its clock; the
// one behind sees a lease that is renewed and leaves it. The job ends.
import { test } from "node:test";
import assert from "node:assert/strict";
import { memoryStore, type MemoryStore } from "../src/integration/fake-host.ts";
import {
  attempts,
  chargeOf,
  closed,
  fresh,
  kanbanState,
  load,
  loop,
} from "./support/adlc-races-jobs.ts";
import { openWorld, optionsFor, race, type Order } from "./support/adlc-races.ts";

const DAY = 86_400_000;
/** The runner `first` makes its call whenever it can. */
const prefers = (first: number): Order => ({
  pick: (able) => (able.includes(first) ? first : able[0]!),
});

for (const ahead of [0, 1])
  for (const first of [0, 1])
    test(`runner ${"AB"[ahead]} is a day ahead, runner ${"AB"[first]} goes first: each run starts once and is charged once`, async (t) => {
      // longer than the clocks differ: see the next test
      const options = optionsFor(false, { attemptMs: 2 * DAY });
      let store: MemoryStore | undefined;
      const w = await openWorld(fresh(kanbanState()), {
        options,
        acts: [{ after: 50_000 }],
        hostAhead: DAY,
        open: async (state) => (store = memoryStore(state)),
      });
      const actors = ["A", "B"].map((name, i) =>
        loop(name, options, i === ahead ? { ahead: DAY } : {}),
      );
      await race(w, actors, prefers(first));
      const rounds = w.h.calls.filter((c) => c.method === "capacity").length;
      const { writes } = store!;
      const s = await closed(w);
      const all = attempts(s);
      assert.deepEqual(
        all.map((a) => [a.outcome, chargeOf(s, a)]),
        [
          ["accepted", 500],
          ["accepted", 500],
        ],
      );
      assert.equal(w.h.starts.length, all.length, "one start for each attempt");
      assert.equal(s.accounting.length, all.length, "one line for each run");
      t.diagnostic(`${writes} saves in ${rounds} rounds`);
      assert.ok(rounds > 20, `only ${rounds} rounds`);
      assert.ok(writes <= rounds, `${writes} saves in ${rounds} rounds`);
    });

test("a runner that is ahead by more than the time of a run stops it at its deadline, once, and a person is asked", async () => {
  const options = optionsFor(false);
  const w = await openWorld(fresh(kanbanState()), { options, acts: ["hang"], hostAhead: DAY });
  await race(w, [loop("A", options), loop("B", options, { ahead: DAY })], prefers(0));
  const s = await load(w);
  assert.deepEqual(
    attempts(s).map((a) => [a.outcome, a.cancel?.reason]),
    [["cancelled", "it ran past its deadline"]],
  );
  assert.deepEqual([w.h.starts.length, s.accounting.length, s.pending.length], [1, 1, 1]);
});
