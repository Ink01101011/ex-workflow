// ADLC C5 (ex-workflow #61, spec C5 N84 to N87): each field of each argument is replaced by junk.
// A function that answers `Checked` never throws, and junk where an id belongs is never accepted.
import { test } from "node:test";
import assert from "node:assert/strict";
import { authorizationPolicy, grantOf } from "../common/adlc/authorization-policy.ts";
import {
  addRequest,
  endRecord,
  issueRecord,
  readBook,
  useRecord,
} from "../common/adlc/authorization.ts";
import type { Checked } from "../common/adlc/types.ts";
import { kanban } from "../methodologies/kanban/index.ts";
import {
  AUTHORIZATION_KEY,
  authorizationsOf,
  checkCurrent,
  currentTexts,
} from "./authorization-current.ts";
import {
  consumeAuthorization,
  issueAuthorization,
  requestAuthorization,
  revokeAuthorization,
  supersedeStale,
} from "./authorization.ts";
import {
  approve,
  at,
  board,
  call,
  currentOf,
  edit,
  identity,
  makeSetup,
  policy,
  ref,
  refused,
  request,
  seqOf,
  target,
  value,
  workers,
} from "./authorization.fixtures.ts";
import { writeExt } from "./ext.ts";

const setup = makeSetup(kanban());
const s0 = board(setup);
const asked = request(s0, setup);
const granted = approve(asked, setup);

const cyclic: Record<string, unknown> = {};
cyclic["self"] = cyclic;
const bare: unknown = Object.create(null);
/** No text can be made of it: a template and `Object.hasOwn` throw. */
const noText = { toString: 1, valueOf: 1 };
const JUNK: [string, unknown][] = [
  ["undefined", undefined],
  ["null", null],
  ["0", 0],
  ["-1", -1],
  ["NaN", NaN],
  ["true", true],
  ["empty text", ""],
  ["[]", []],
  ["[null]", [null]],
  ["{}", {}],
  ["BigInt", 1n],
  ["Symbol", Symbol("x")],
  ["function", () => "x"],
  ["cyclic", cyclic],
  ["no prototype", bare],
  ["no text", noText],
];
const boom = () => {
  throw new Error("boom");
};

type Tree = Record<string, unknown>;
/** The name of a kind of junk, and how it takes the place of a field. */
type Way = [string, (o: Tree, key: string) => void];
const isTree = (v: unknown): v is Tree => typeof v === "object" && v !== null;

/** The path of every field, the inner ones too. */
const pathsOf = (v: unknown, at: string[] = []): string[][] =>
  isTree(v) ? Object.keys(v).flatMap((k) => [[...at, k], ...pathsOf(v[k], [...at, k])]) : [];

/** A copy of `root` in which `put` has replaced one field. */
function spoiled(root: Tree, path: string[], put: (o: Tree, key: string) => void): Tree {
  const copy = structuredClone(root);
  let o = copy;
  for (const key of path.slice(0, -1)) o = o[key] as Tree;
  put(o, path.at(-1)!);
  return copy;
}

/** Runs `call` with every field spoiled in every way; returns where junk was accepted. */
function fuzz(root: Tree, run: (args: any) => Checked<unknown>): string[] {
  assert.ok(run(structuredClone(root)).ok, "positive control");
  const accepted = new Set<string>();
  for (const path of pathsOf(root)) {
    const ways = JUNK.map(([name, junk]): Way => [name, (o, key) => (o[key] = junk)]);
    // an argument itself is a value by the time the function has it
    if (path.length > 1)
      ways.push([
        "throwing getter",
        (o, key) => Object.defineProperty(o, key, { enumerable: true, get: boom }),
      ]);
    for (const [name, put] of ways) {
      const where = `${path.join("/")} = ${name}`;
      let r: Checked<unknown>;
      try {
        r = run(spoiled(root, path, put));
      } catch (e) {
        return assert.fail(`${where} throws ${String(e)}`);
      }
      if (r.ok) accepted.add(path.join("/"));
      else assert.ok(r.rejections.length > 0, `${where}: refused without a reason`);
    }
  }
  return [...accepted];
}

/** The engine does not read when the attempt was stored. */
const AT = "current/attempt/at";

test("N84: a request with junk in any field is a refusal, not a throw", () => {
  const input = { grantId: "g-1", ...target, identity, workflowRevision: seqOf(s0), by: "host" };
  const run = (a: any) => requestAuthorization(s0, setup, a.input, a.current);
  assert.deepEqual(fuzz({ input, current: currentOf(s0, setup, 2) }, run), [AT]);
});

test("N84: an approval with junk in any field is a refusal, not a throw", () => {
  const input = {
    grantId: "g-1",
    decision: "approve",
    by: "lead",
    actor: "agent-9",
    note: "",
    expiresAt: at(13),
    workers,
  };
  const run = (a: any) => issueAuthorization(asked, setup, a.input, a.current);
  // an empty note is a note
  assert.deepEqual(fuzz({ input, current: currentOf(asked, setup, 3) }, run), ["input/note", AT]);
});

test("N84: a use with junk in any field is a refusal, not a throw", () => {
  const current = currentOf(granted, setup, 5);
  const input = { grantId: "g-1", request: call(current), purpose: "start", workers };
  const run = (a: any) => consumeAuthorization(granted, setup, a.input, a.current);
  assert.deepEqual(fuzz({ input, current }, run), [AT]);
});

test("N84: a revoke or a sweep with junk in any field is a refusal, not a throw", () => {
  const input = { grantId: "g-1", by: "ann", reason: "stop" };
  const revoke = (a: any) => revokeAuthorization(granted, a.input, a.now);
  assert.deepEqual(fuzz({ input, now: at(5) }, revoke), []);
  const current = currentOf(granted, setup, 5);
  const sweep = (a: any) => supersedeStale(granted, setup, a.item, a.current);
  assert.deepEqual(fuzz({ item: "T-1", current }, sweep), [AT]);
});

test("N84: the texts, the policy, the setup and the stored book take junk without a throw", () => {
  const current = currentOf(granted, setup, 5);
  const texts = (a: any) => currentTexts(granted, setup, a.item);
  assert.deepEqual(fuzz({ item: "T-1" }, texts), []);
  const check = (a: any) => checkCurrent(granted, setup, a.item, a.current);
  // it compares the texts; the attempt and the time are checked elsewhere
  const given = { item: "T-1", current: { brief: current.brief, profile: current.profile } };
  assert.deepEqual(fuzz(given, check), []);
  assert.ok(!fuzz({ policy }, (a) => authorizationPolicy(a.policy)).includes("policy"));
  const book = value(readBook(granted.ext![AUTHORIZATION_KEY]));
  const read = (a: any) => authorizationsOf(writeExt(granted, AUTHORIZATION_KEY, a.book));
  // `undefined` is a state without a book
  assert.deepEqual(fuzz({ book }, read), ["book", "book/records", "book/records/0/uses"]);
  for (const [name, junk] of JUNK)
    for (const key of ["methodology", "policy", "facts"]) {
      const r = supersedeStale(granted, { ...setup, [key]: junk } as never, "T-1", current);
      // a sweep does not read the policy
      if (key !== "policy" && name !== "function") assert.equal(r.ok, false, `${key} = ${name}`);
    }
});

test("N84: the pure book functions take junk without a throw", () => {
  const empty = value(readBook(undefined));
  const [record] = value(authorizationsOf(asked));
  const add = (a: any) => addRequest(a.book, a.record);
  // `[]` is a list of records, and the version is checked by `readBook`, which gives every book
  assert.deepEqual(fuzz({ book: empty, record: record as never }, add), [
    "book/version",
    "book/records",
    "record/uses",
  ]);
  const open = value(readBook(asked.ext![AUTHORIZATION_KEY]));
  const by = { issuedBy: "lead", issuerActor: "agent-9", expiresAt: at(13) };
  const issue = (a: any) => issueRecord(open, a.grantId, a.by, a.now);
  assert.deepEqual(fuzz({ grantId: "g-1", by, now: at(3) }, issue), ["by/issuerActor"]);
  const book = value(readBook(granted.ext![AUTHORIZATION_KEY]));
  const asks = call(currentOf(granted, setup, 5));
  const use = (a: any) => useRecord(book, a.grantId, a.request, a.now);
  assert.deepEqual(fuzz({ grantId: "g-1", request: asks, now: at(5) }, use), []);
  const why = { by: "ann", reason: "stop" };
  const end = (a: any) => endRecord(book, a.grantId, a.to, a.why, a.now);
  fuzz({ grantId: "g-1", to: "revoked", why, now: at(5) }, end);
  fuzz({ record: book.records[0] as never }, (a) => grantOf(a.record));
});

test("N85: a sweep for an attempt without all four ids ends nothing", () => {
  const current = currentOf(granted, setup, 5);
  for (const key of ["runId", "dispatchId", "attemptId"])
    for (const id of [undefined, "", 7]) {
      const attempt = { ...current.attempt, ref: { ...ref, [key]: id } } as never;
      const r = supersedeStale(granted, setup, "T-1", { ...current, attempt });
      assert.deepEqual(refused(r), ["grant-denied /attempt"], `${key} = ${String(id)}`);
    }
});

test("N86: an argument is read once, so it cannot change between two checks", () => {
  const s = edit(granted, { title: "B" });
  const current = currentOf(s, setup, 5);
  const old = currentOf(granted, setup, 5).brief.digest;
  let reads = 0;
  const asks = call(current);
  Object.defineProperty(asks, "inputDigest", {
    enumerable: true,
    get: () => (reads++ === 0 ? current.brief.digest : old),
  });
  const input = { grantId: "g-1", request: asks, purpose: "start" as const, workers };
  assert.deepEqual(refused(consumeAuthorization(s, setup, input, current)), [
    "grant-denied /inputDigest",
  ]);
  assert.equal(reads, 1);
});

test("N87: the grant itself is compared with what is current, not only the request", () => {
  const s = edit(granted, { title: "B" });
  const current = currentOf(s, setup, 5);
  // the resource is wrong too: that is a later step
  const asks = call(current, { resource: "git:o/other#main" });
  const input = { grantId: "g-1", request: asks, purpose: "start" as const, workers };
  const r = consumeAuthorization(s, setup, input, current);
  assert.deepEqual(refused(r), ["grant-denied /inputDigest"]);
});
