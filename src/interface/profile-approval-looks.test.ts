import { test } from "node:test";
import assert from "node:assert/strict";
import type { EvidenceBook } from "../common/adlc/evidence-book.ts";
import type { Digest } from "../common/adlc/types.ts";
import type { WorkflowState } from "../core/types.ts";
import { failedLooks, openLooks, unclearLooks, type Held } from "./profile-approval-looks.ts";

const TEXT: Digest = `sha256:${"a".repeat(64)}`;
const OTHER: Digest = `sha256:${"b".repeat(64)}`;
type Sent = [id: string, seq: number, role: string, kinds?: string[]];
type HandIn = [seq: number, role: string];
/** The runs that are open on an item with these dispatches and these hand-ins. */
const open = (
  sent: Sent[],
  handIns: HandIn[],
  held?: Partial<Held>,
  stood: [seq: number, digest: Digest][] = [],
): string[] => {
  const dispatches = sent.map(([id, seq, role, kinds]) => ({
    id,
    seq,
    worker: { role, actor: id },
    ...(kinds ? { kinds } : {}),
  }));
  const subjects = stood.map(([seq, artifactDigest]) => ({ seq, artifactDigest }));
  const book = { items: { "T-1": { dispatches, subjects, reports: [] } } };
  const events = handIns.map(([seq, by]) => ({
    seq,
    by,
    at: "",
    type: "item.completed",
    payload: { id: "T-1" },
  }));
  const during = held ? [{ item: "T-1", after: 0, until: Infinity, ...held }] : [];
  return openLooks(
    { events, items: {} } as unknown as WorkflowState<string>,
    book as unknown as EvidenceBook,
    during,
    TEXT,
  ).map((look) => look.run);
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
    assert.deepEqual(open(sent, handIns, {}), expected);
  });

test("NE17: only the runs of the time in which the item had the text count", () => {
  const sent: Sent[] = [
    ["a", 1, "dev"],
    ["b", 4, "dev"],
    ["c", 7, "dev"],
  ];
  assert.deepEqual(open(sent, [], { after: 2, until: 6 }), ["b"]);
  // with a kind of the gate, also one that was sent before
  const named = sent.map(([id, seq, role]): Sent => [id, seq, role, ["held-out"]]);
  assert.deepEqual(open(named, [], { after: 2, until: 6 }), ["a", "b"]);
});

test("NE17: an item without the candidate counts for the time in which the digest was its subject", () => {
  const kinds = ["regression"];
  const sent: Sent[] = [
    ["a", 1, "dev"],
    ["b", 2, "qa", kinds],
    ["c", 4, "dev"],
    ["d", 5, "qa", kinds],
    ["e", 7, "dev"],
    ["f", 8, "qa", kinds],
  ];
  assert.deepEqual(open(sent, [], undefined, [[1, OTHER]]), []);
  assert.deepEqual(
    open(sent, [], undefined, [
      [3, TEXT],
      [6, OTHER],
    ]),
    ["b", "c", "d"],
  );
  // sent for another text: also "b", when the item stood for that one then
  assert.deepEqual(
    open(sent, [], undefined, [
      [1, OTHER],
      [3, TEXT],
      [6, OTHER],
    ]),
    ["c", "d"],
  );
  // the text came back, and with it the look that was sent for it
  assert.deepEqual(
    open(sent, [], undefined, [
      [1, TEXT],
      [3, OTHER],
      [6, TEXT],
    ]),
    ["b", "e", "f"],
  );
  // it is named once, however often the item stood for the text
  const often: [number, Digest][] = [
    [3, TEXT],
    [6, TEXT],
  ];
  assert.deepEqual(open(sent, [], {}, often), ["a", "b", "c", "d", "e", "f"]);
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
