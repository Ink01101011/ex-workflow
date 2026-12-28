import { test } from "node:test";
import assert from "node:assert/strict";
import type { EvidenceBook } from "../common/adlc/evidence-book.ts";
import type { WorkflowState } from "../core/types.ts";
import { failedLooks, openLooks, unclearLooks, type Held } from "./profile-approval-looks.ts";

type Sent = [id: string, seq: number, role: string, kinds?: string[]];
type HandIn = [seq: number, role: string];
/** The runs that are open on an item with these dispatches and these hand-ins. */
const open = (sent: Sent[], handIns: HandIn[], held: Partial<Held> = {}): string[] => {
  const dispatches = sent.map(([id, seq, role, kinds]) => ({
    id,
    seq,
    worker: { role, actor: id },
    ...(kinds ? { kinds } : {}),
  }));
  const book = { items: { "T-1": { dispatches, subjects: [], reports: [] } } };
  const events = handIns.map(([seq, by]) => ({
    seq,
    by,
    at: "",
    type: "item.completed",
    payload: { id: "T-1" },
  }));
  const during = { item: "T-1", after: 0, until: Infinity, ...held };
  return openLooks(
    { events } as unknown as WorkflowState<string>,
    book as unknown as EvidenceBook,
    [during],
  ).map((why) => /^run "(.*?)"/.exec(why)![1]!);
};

const CASES: [string, Sent[], HandIn[], string[]][] = [
  ["it is at work", [["a", 1, "dev"]], [], ["a"]],
  ["it handed in", [["a", 1, "dev"]], [[2, "dev"]], []],
  [
    "each of two runs handed in",
    [
      ["a", 1, "dev"],
      ["b", 3, "dev"],
    ],
    [
      [2, "dev"],
      [4, "dev"],
    ],
    [],
  ],
  [
    "one of two at once handed in",
    [
      ["a", 1, "dev"],
      ["b", 2, "dev"],
    ],
    [[3, "dev"]],
    ["b"],
  ],
  ["it was sent after the hand-in", [["a", 3, "dev"]], [[2, "dev"]], ["a"]],
  ["another role handed in", [["a", 1, "qa"]], [[2, "dev"]], ["a"]],
  [
    "the one that handed in had other kinds",
    [
      ["a", 1, "dev", ["notes"]],
      ["b", 2, "dev"],
    ],
    [[3, "dev"]],
    ["b"],
  ],
  ["a hand-in is no report of a kind", [["a", 1, "dev", ["held-out"]]], [[2, "dev"]], ["a"]],
];
for (const [name, sent, handIns, expected] of CASES)
  test(`NE17: a run without kinds: ${name}`, () => {
    assert.deepEqual(open(sent, handIns), expected);
  });

test("NE17: only the runs of the time in which the item had the text count", () => {
  const sent: Sent[] = [
    ["a", 1, "dev"],
    ["b", 4, "dev"],
    ["c", 7, "dev"],
  ];
  assert.deepEqual(open(sent, [], { after: 2, until: 6 }), ["b"]);
});

test("PE10: a run has a verdict when one kind of the gate failed in it, and none when one was inconclusive", () => {
  const D = `sha256:${"a".repeat(64)}` as const;
  const count = (kinds: string[] | undefined, outcome: string, said: Record<string, string>) => {
    const dispatches = [{ id: "a", seq: 1, worker: { role: "dev", actor: "a" }, kinds }];
    const evidence = Object.entries(said).map(([kind, result]) => ({ kind, result }));
    const reports = [{ id: "a", artifactDigest: D, outcome, evidence }];
    const book = { items: { "T-1": { dispatches, subjects: [], reports } } };
    const read = book as unknown as EvidenceBook;
    return [failedLooks(read, D).length, unclearLooks(read, [D, D])];
  };
  assert.deepEqual(count(["held-out"], "inconclusive", { "held-out": "inconclusive" }), [0, 1]);
  // one failed look is the verdict, whatever else was not clear
  const both = { "held-out": "inconclusive", regression: "failed" };
  assert.deepEqual(count(["held-out", "regression"], "inconclusive", both), [1, 0]);
  // sent for something else, and it looked at a kind of the gate
  assert.deepEqual(
    count(["lint"], "failed", { "held-out": "inconclusive", lint: "failed" }),
    [0, 1],
  );
  assert.deepEqual(count(["lint"], "crashed", {}), [0, 0]);
  assert.deepEqual(count(undefined, "crashed", {}), [0, 1]);
});
