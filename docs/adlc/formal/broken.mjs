// The broken models of #66: each leaves one rule of Lifecycle.tla out. TLC has to find what goes wrong,
// and `product` says what the code does at the step where the broken model goes on. That part is written
// by hand from the spec; test/adlc-formal-traces.test.ts plays the steps on the code and compares.
// Used by scripts/check-formal.mjs and by that test.

/**
 * `breaks`: the property that has to be violated. `property`: check this one alone, `lead`: an action
 * constraint of Broken.tla; without them the configuration is Lifecycle.cfg with one word in `Off`.
 * `product.step`: the last step of this name is the one that the code does not take. `says`: a part of each refusal and
 * of each reason for an end that this step gives.
 * `leaves`: what is stored after it, as far as it is not what was there before the step.
 */
export const BROKEN = {
  "start-grant": {
    off: "start-grant",
    property: "RevokedIsNotUsed",
    lead: "RevokesWhatWasGiven",
    breaks: "RevokedIsNotUsed",
    product: {
      step: "Launch",
      spec: "C3 I5, X28: a grant that was revoked while its run is queued starts nothing",
      says: ["grant-denied", "is revoked"],
      leaves: {
        items: { i1: { status: "todo" } },
        attempts: [{ state: "ended", outcome: "denied" }],
      },
    },
  },
  "start-grant-edited": {
    off: "start-grant",
    property: "OldTextIsNotUsed",
    breaks: "OldTextIsNotUsed",
    product: {
      step: "Launch",
      spec: "C3 I5, X27: a start for the text of before is not made",
      says: ["grant-denied", "is superseded"],
      leaves: {
        items: { i1: { status: "todo" } },
        attempts: [{ state: "ended", outcome: "denied", start: "superseded" }],
      },
    },
  },
  "effect-grant": {
    off: "effect-grant",
    property: "RevokedIsNotUsed",
    lead: "RevokesWhatWasGiven",
    breaks: "RevokedIsNotUsed",
    product: {
      step: "PermitEffect",
      spec: "C3 I5, C5 section 5: a revoke before the use stops the use",
      says: ["grant-denied /status"],
      leaves: {},
    },
  },
  "effect-grant-edited": {
    off: "effect-grant",
    property: "OldTextIsNotUsed",
    breaks: "OldTextIsNotUsed",
    product: {
      step: "PermitEffect",
      spec: "C3 I5, C5 section 5: a yes to the text of before permits nothing",
      says: ["grant-denied"],
      leaves: {},
    },
  },
  "effect-grant-cancelled": {
    off: "effect-grant",
    property: "CancelledIsNotUsed",
    lead: "YesBeforeTheCancel",
    breaks: "CancelledIsNotUsed",
    product: {
      step: "PermitEffect",
      spec: "C5 section 5: a run that is to stop gets no permit",
      says: ["grant-denied /attempt/cancel"],
      leaves: {},
    },
  },
  fence: {
    off: "fence",
    breaks: "EndedByItsHolder",
    product: {
      step: "EndUnstarted",
      spec: "C3 I7, X17: after a takeover the old holder ends nothing",
      says: ["let-go"],
      leaves: {},
    },
  },
  "ack-after-commit": {
    off: "ack-after-commit",
    breaks: "AcknowledgedIsCommitted",
    product: {
      step: "Acknowledge",
      spec: "C3 I10: a receipt is acknowledged only after it is in the state",
      says: ["stale-lease /hold"],
      leaves: {},
    },
  },
  "ask-after-unknown": {
    off: "ask-after-unknown",
    breaks: "NoRetryWithoutAPerson",
    product: {
      step: "EndUnknown",
      spec: "C3 I3, X9: an unknown end asks a person, and its item does not go back to the queue",
      says: ["was out of reach for too long"],
      leaves: {
        items: { i1: { status: "awaiting_human" } },
        attempts: [{ state: "ended", outcome: "unknown", charges: 1 }],
      },
    },
  },
  "persons-word": {
    off: "persons-word",
    breaks: "NoRetryWithoutAPerson",
    product: {
      step: "AnswerOfNobody",
      spec: "C3 I3, X35: a role is no person who may answer",
      says: ["actor-conflict /by"],
      leaves: {},
    },
  },
  seal: {
    off: "seal",
    breaks: "OneCharge",
    product: {
      step: "EndUnstarted",
      spec: "C3 I3, X5: without a seal nobody knows that it never started, so it is unknown and asked",
      says: ["cannot prove that it never ran"],
      leaves: {
        items: { i1: { status: "awaiting_human" } },
        attempts: [{ state: "ended", outcome: "unknown", charges: 1 }],
      },
    },
  },
  "end-is-final": {
    off: "end-is-final",
    breaks: "EndIsFinal",
    product: {
      step: "EndUnknown",
      spec: "C3 I12: an attempt that has ended gets no other end",
      says: ["let-go"],
      leaves: {},
    },
  },
  "late-replaces": {
    off: "late-replaces",
    breaks: "OneCharge",
    product: {
      step: "BookLate",
      spec: "C3 I2, I8, X25: a late receipt corrects the line and adds none",
      says: [],
      leaves: { attempts: [{ receipt: true, charges: 1 }] },
    },
  },
  "effect-once": {
    off: "effect-once",
    breaks: "OneEffect",
    product: {
      step: "DoEffect",
      spec: "C3 I5, X30: the same key gets no second permit",
      says: ["effect-replayed /effectKey"],
      leaves: {},
    },
  },
  trusted: {
    off: "trusted",
    breaks: "EvidenceBehindSuccess",
    product: {
      step: "Commit",
      spec: "C5 section 3, N37: a report of a host that is not trusted opens no gate",
      says: ["its evidence was refused: forged-attestation"],
      leaves: {
        items: { i1: { status: "awaiting_human" } },
        attempts: [{}, { state: "ended", outcome: "not-accepted", receipt: true, charges: 1 }],
      },
    },
  },
  independent: {
    off: "independent",
    breaks: "EvidenceBehindSuccess",
    product: {
      step: "Commit",
      spec: "C5 section 3, N41: the author under another role is no reviewer",
      says: ["the review by 'qa' is not independent of the authors"],
      leaves: {
        items: { i1: { status: "awaiting_human" } },
        attempts: [{}, { state: "ended", outcome: "not-accepted", receipt: true, charges: 1 }],
      },
    },
  },
  current: {
    off: "current",
    lead: "NewTextAtTheGate",
    breaks: "EvidenceBehindSuccess",
    product: {
      step: "ApproveGate",
      spec: "C5 N58, X45: evidence about the text of before opens no gate",
      says: ["is stale (edited)"],
      leaves: {},
    },
  },
  "current-in-review": {
    off: "current",
    breaks: "CleanSuccess",
    product: {
      step: "Commit",
      spec: "C3 X22: a report about the text of before is not accepted",
      says: ["'review' is stale (edited)"],
      leaves: {
        items: { i1: { status: "awaiting_human" } },
        attempts: [{}, { state: "ended", outcome: "not-accepted", receipt: true, charges: 1 }],
      },
    },
  },
  "current-commit": {
    off: "current",
    lead: "NewCommitAtTheGate",
    breaks: "EvidenceBehindSuccess",
    product: {
      step: "ApproveGate",
      spec: "C5 N58, X45: evidence of the old commit opens no gate",
      says: ["is stale (other-subject)"],
      leaves: {},
    },
  },
};

/** The configuration of a broken model, made from the text of Lifecycle.cfg. */
export function configOf({ off, property, lead }, cfg) {
  let text = cfg.replace("Off = {}", `Off = {"${off}"}`);
  if (text === cfg) throw new Error("Lifecycle.cfg has no Off = {}");
  if (lead) text = text.replace("CONSTANTS", `ACTION_CONSTRAINT ${lead}\nCONSTANTS`);
  if (property) text = text.replace(/^INVARIANTS[^]*$/m, `PROPERTIES\n  ${property}\n`);
  return text;
}

/** What the test compares after a step; an attempt that was not made yet is left out. */
const viewOf = ({ item, att, host }) => ({
  items: Object.fromEntries(
    Object.entries(item).map(([id, { status, stage }]) => [id, { status, stage }]),
  ),
  attempts: att
    .map(({ state, outcome, start, effect, receipt, charges }, k) => ({
      state,
      outcome,
      start,
      effect,
      receipt,
      charges,
      begun: host[k].begun,
      effects: host[k].effects,
      acked: host[k].acked,
    }))
    .filter(({ state }) => state !== "none"),
});

/** The choices of a step that TLC does not name; the state after it tells them. */
const CHOICES = {
  Decide: ({ a, grant }, { att }) => ({ word: att[a - 1][grant] }),
  HostEnd: ({ a }, { host }) => ({ ...host[a - 1].receipt }),
};

/** The fixture of a trace that TLC wrote as JSON. */
export function fixtureOf(name, models, trace) {
  const { off, breaks, product } = BROKEN[name];
  const steps = trace.counterexample.action.map(([, { name: action, context }, [, after]]) => ({
    action,
    with: { ...context, ...CHOICES[action]?.(context, after) },
    after: viewOf(after),
  }));
  const { step, ...expected } = product;
  const at = steps.findLastIndex(({ action }) => action === step) + 1;
  if (!at) throw new Error(`the counterexample of ${name} has no step ${step}`);
  return { name, off, breaks, models, product: { at, ...expected }, steps };
}

/** JSON as the formatter of the repository leaves it: what fits stands on one line. */
export function textOf(value, indent = "", room = 100) {
  if (typeof value !== "object" || value === null) return JSON.stringify(value);
  const isList = Array.isArray(value);
  const parts = (inner, left) =>
    isList
      ? value.map((v) => textOf(v, inner, left - 1))
      : Object.entries(value).map(([k, v]) => `"${k}": ${textOf(v, inner, left - k.length - 5)}`);
  const [open, close] = isList ? "[]" : "{}";
  const pad = isList || !parts("", 0).length ? "" : " ";
  const line = `${open}${pad}${parts("", Infinity).join(", ")}${pad}${close}`;
  const isTable = isList && value.length > 1 && value.every((v) => typeof v === "object");
  if (line.length <= room && !isTable && !line.includes("\n")) return line;
  const inner = `${indent}  `;
  const rows = parts(inner, 100 - inner.length).map((row) => `${inner}${row}`);
  return `${open}\n${rows.join(",\n")}\n${indent}${close}`;
}
