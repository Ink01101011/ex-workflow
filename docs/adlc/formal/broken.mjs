// The broken models of #66: each leaves one rule of Lifecycle.tla out. TLC has to find what goes wrong,
// and `product` says what the code does at the step where the broken model goes on. That part is written
// by hand from the spec; test/adlc-formal-traces.test.ts plays the steps on the code and compares.
// Used by scripts/check-formal.mjs and by that test.

/**
 * `breaks`: the property that has to be violated. `property`: check this one alone, `lead`: an action
 * constraint of Broken.tla, `bounds`: other ones. Without them the configuration is Lifecycle.cfg with one
 * word in `Off`.
 * `product.step`: the last step of this name is the one that the code does not take. `says`: a part of
 * each refusal and of each reason for an end that this step gives. `leaves`: what is
 * stored after it, as far as it is not what was there before the step.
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
  "effect-text": {
    off: "effect-text",
    breaks: "AsksOnItsText",
    product: {
      step: "AskEffect",
      spec: "C3 D20, X81: a run that began on another text asks for no effect",
      says: ["grant-denied /attempt/inputDigest"],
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
  "only-delivered": {
    off: "only-delivered",
    breaks: "ReviewedIsDelivered",
    product: {
      step: "EndUnknown",
      spec: "C3 D4, X9: a lost run delivered nothing, so its item does not go on to the review",
      says: ["was out of reach for too long"],
      leaves: {
        items: { i1: { status: "awaiting_human" } },
        attempts: [{ state: "ended", outcome: "unknown", charges: 1 }],
      },
    },
  },
  "new-subject": {
    off: "new-subject",
    breaks: "ReviewedIsDelivered",
    product: {
      step: "Commit",
      spec: "C5 section 6: what accepted work delivered is recorded before it is reviewed",
      says: [],
      leaves: {
        items: { i1: { status: "todo", stage: "review", subject: 1 } },
        attempts: [{ state: "ended", outcome: "accepted", receipt: true, charges: 1 }],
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
  "independent-unseen": {
    off: "independent",
    bounds: { Items: "{i1}", Runners: "{r1}", MaxAttempts: "3" },
    property: "FailedIsNoReviewer",
    lead: "OneFailsOneDelivers",
    breaks: "FailedIsNoReviewer",
    product: {
      step: "Dispatch",
      spec: "C3 X48: who worked on the item and gave no accepted report is not sent to review",
      says: ["actor-conflict /actor"],
      leaves: {},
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

/** What a broken model has other than Lifecycle.cfg, in the words of a configuration. */
export const changesOf = ({ off, property, lead, bounds = {} }) => [
  `Off = {"${off}"}`,
  ...Object.entries(bounds).map(([name, value]) => `${name} = ${value}`),
  ...(lead ? [`ACTION_CONSTRAINT ${lead}`] : []),
  ...(property ? [`PROPERTIES ${property}, and nothing else is checked`] : []),
];

/** The configuration of a broken model, made from the text of Lifecycle.cfg. */
export function configOf({ off, property, lead, bounds = {} }, cfg) {
  let text = cfg.replace("Off = {}", `Off = {"${off}"}`);
  if (text === cfg) throw new Error("Lifecycle.cfg has no Off = {}");
  for (const [name, value] of Object.entries(bounds)) {
    const line = new RegExp(`^  ${name} = .*$`, "m");
    if (!line.test(text)) throw new Error(`Lifecycle.cfg has no bound ${name}`);
    text = text.replace(line, `  ${name} = ${value}`);
  }
  if (lead) text = text.replace("CONSTANTS", `ACTION_CONSTRAINT ${lead}\nCONSTANTS`);
  if (property) text = text.replace(/^INVARIANTS[^]*$/m, `PROPERTIES\n  ${property}\n`);
  return text;
}
