// What the host says an item stands for (C3-spec section 7, "Integration"; X45 has the whole flow).
import { test } from "node:test";
import assert from "node:assert/strict";
import { addItem } from "../core/items/record.ts";
import { init } from "../core/methodology.ts";
import type { Methodology, WorkflowState } from "../core/types.ts";
import { EVIDENCE_KEY } from "../interface/evidence-state.ts";
import { kanban } from "../methodologies/kanban/index.ts";
import { recordArtifact } from "./artifact.ts";
import { fakeHost, memoryStore, type MemoryStore } from "./fake-host.ts";
import { at, D, optionsFixture } from "./fixtures.ts";

type Input = Parameters<typeof recordArtifact>[2];
const input: Input = {
  item: "T-1",
  commit: "1".repeat(40),
  artifactDigest: D,
  stage: "delivered",
  hostId: "host-1",
  by: { actor: "agent-7", role: "worker" },
};
function board(): MemoryStore {
  const methodology = kanban() as unknown as Methodology<unknown, string>;
  const s = init({ methodology, config: {}, now: at(0) }).state;
  return memoryStore(
    addItem(
      s,
      { id: "T-1", title: "one" },
      "service-request-manager",
      at(0),
    ) as WorkflowState<string>,
  );
}
const tell = (store: MemoryStore, over: object = {}) =>
  recordArtifact({ ...fakeHost({ now: at(5) }), store }, optionsFixture(), { ...input, ...over });
const subjects = async (store: MemoryStore) => {
  const { state } = await store.load();
  const book = state.ext?.[EVIDENCE_KEY] as
    | { items: Record<string, { subjects: Array<Record<string, unknown>> }> }
    | undefined;
  return (book?.items["T-1"]?.subjects ?? []).map(({ stage, by }) => [stage, by]);
};

test("the same record again changes nothing, whoever says it", async () => {
  const store = board();
  assert.deepEqual(await tell(store), { ok: true, value: undefined });
  assert.deepEqual(await tell(store), { ok: true, value: undefined });
  assert.ok((await tell(store, { by: { actor: "merge-bot", role: "worker" } })).ok);
  assert.equal(store.writes, 1);
  const merged = { stage: "integrated", by: { actor: "merge-bot", role: "worker" } };
  assert.ok((await tell(store, merged)).ok);
  assert.ok((await tell(store, merged)).ok);
  assert.equal(store.writes, 2);
  assert.deepEqual(await subjects(store), [
    ["delivered", input.by],
    ["integrated", merged.by],
  ]);
  // a merge is not taken back
  const back = await tell(store);
  assert.deepEqual(back.ok ? [] : back.refusals.map((r) => r.path), ["/stage"]);
  assert.equal(store.writes, 2);
});

test("a save that throws after it wrote records it once", async () => {
  const store = board();
  store.failNext("after");
  assert.ok((await tell(store)).ok);
  assert.deepEqual([store.writes, (await subjects(store)).length], [1, 1]);
});

test("another host, junk in any field or a broken record: refused, nothing written", async () => {
  const store = board();
  const junk: unknown[] = [undefined, null, 0, "", "x", "__proto__", [], {}, () => 1, 10n];
  const cases: object[] = [{ hostId: "host-9" }, { by: { actor: "a ", role: "worker" } }];
  for (const j of junk) {
    for (const key of Object.keys(input)) cases.push({ [key]: j });
    if (j !== "x" && j !== "__proto__") cases.push({ by: { ...input.by, actor: j } });
    if (j !== "x") cases.push({ by: { ...input.by, role: j } });
  }
  for (const [i, over] of cases.entries())
    assert.equal((await tell(store, over)).ok, false, `${i}`);
  const ports = { ...fakeHost(), store };
  for (const j of junk)
    assert.equal((await recordArtifact(ports, optionsFixture(), j as Input)).ok, false);
  assert.equal(store.writes, 0);
  const { state } = await store.load();
  const broken = memoryStore({ ...state, ext: { integrated: { v: 2 } } });
  const refused = await tell(broken);
  assert.deepEqual(
    [refused.ok ? "" : refused.refusals[0]!.code, broken.writes],
    ["invalid-record", 0],
  );
});
