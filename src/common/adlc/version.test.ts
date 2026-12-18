import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CONTRACT_VERSION,
  SUPPORTED_CONTRACT_VERSIONS,
  checkContractVersion,
  negotiateContractVersion,
} from "./version.ts";

test("the engine writes version 1 and reads only version 1", () => {
  assert.equal(CONTRACT_VERSION, 1);
  assert.deepEqual(SUPPORTED_CONTRACT_VERSIONS, [1]);
  assert.ok(Object.isFrozen(SUPPORTED_CONTRACT_VERSIONS));
});

test("negotiation picks the highest common version", () => {
  assert.deepEqual(negotiateContractVersion([1]), { ok: true, value: 1 });
  assert.deepEqual(negotiateContractVersion([3, 1, 2]), { ok: true, value: 1 });
  assert.deepEqual(negotiateContractVersion([1, 2], [1, 2]), { ok: true, value: 2 });
});

test("negotiation with no common version is unknown-schema, never a downgrade", () => {
  for (const offered of [[], [2], [0], [1.5]]) {
    const r = negotiateContractVersion(offered);
    assert.equal(r.ok, false);
    if (!r.ok)
      assert.deepEqual(
        r.rejections.map((x) => x.code),
        ["unknown-schema"],
      );
  }
});

test("a document version outside the supported list is unknown-schema", () => {
  assert.deepEqual(checkContractVersion(1), { ok: true, value: 1 });
  for (const v of [2, 0, "1", undefined, null, 1.1]) {
    const r = checkContractVersion(v);
    assert.equal(r.ok, false);
    if (!r.ok) {
      assert.equal(r.rejections[0]?.code, "unknown-schema");
      assert.equal(r.rejections[0]?.path, "/contractVersion");
    }
  }
});

test("a peer offer that is not a list of numbers is unknown-schema, never a throw", () => {
  for (const offered of [null, undefined, "x", 1, {}, Symbol("v")]) {
    const r = negotiateContractVersion(offered as never);
    assert.equal(r.ok, false);
    if (!r.ok)
      assert.deepEqual(
        r.rejections.map((x) => x.code),
        ["unknown-schema"],
      );
  }
  const r = negotiateContractVersion([Symbol("v"), {}, null] as never);
  assert.equal(r.ok, false);
  assert.deepEqual(negotiateContractVersion([Symbol("v"), 1] as never), { ok: true, value: 1 });
});
