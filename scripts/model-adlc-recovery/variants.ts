// The broken protocols. Each leaves out one guard and must break the invariant named here.

export type Broken =
  | "I1"
  | "I2"
  | "I3"
  | "I4"
  | "I5"
  | "I6"
  | "I7"
  | "I8"
  | "I9"
  | "I10"
  | "I13"
  | "I14"
  | "I15"
  | "I16";

/** The table of section 10 of the spec. The last six came from this model: the first spec had no guard there. */
export const VARIANTS = {
  "no-intent": ["I4"],
  "no-cas": ["I1", "I2"],
  "no-fencing": ["I7"],
  "two-writes": ["I2", "I8"],
  "retry-unknown": ["I3"],
  "lease-is-life": ["I3"],
  "absent-is-sealed": ["I3"],
  "consume-after-start": ["I5"],
  "consume-at-launch": ["I5"],
  "check-without-write": ["I5"],
  "free-unknown": ["I8"],
  "held-ignored": ["I6"],
  "ack-first": ["I10"],
  "late-adds": ["I2"],
  "dropped-question": ["I3"],
  // an attempt that `left` is charged, and nobody is asked
  "left-not-asked": ["I3"],
  // a host that lost one entry says `absent` instead of `unknown`
  "forget-is-absent": ["I3", "I8"],
  // sealed after its end, so it never ran, and its charge stays
  "sealed-stays-charged": ["I8"],
  // the runner supervises the holds its calls returned, not those of the record
  "holds-from-answers": ["I13"],
  // the host lost its whole table, and its new table id is not compared
  "wipe-is-absent": ["I3", "I8"],
  // the table id is compared, but was read before the answer it has to vouch for
  "table-read-first": ["I3", "I8"],
} as const satisfies Record<string, readonly Broken[]>;

/** The rules that answer the orders of orders.ts, each left out. */
export const LATER = {
  // an item that a role moved goes on beside the open question about its run
  "moved-goes-on": ["I3"],
  // `fenced` under a lease that is still ours: the runner lets go, and nobody ever has it
  "restored-lets-go": ["I13"],
  // a lease is believed however far ahead it ends
  "lease-from-ahead": ["I13"],
  // such a lease is taken at once: two live runners take the work from each other for ever
  "ahead-at-once": ["I13"],
  // only the lease of such a clock is repaired, by nobody the deadline it wrote
  "deadline-from-ahead": ["I13"],
  "cancel-once": ["I13"],
  "expiry-cancels": ["I14"],
  // an answer, or a question that is asked again, ends the run that another hand has started
  "stops-other-hand": ["I15"],
  // the same for the question about a run that left, asked for the first time
  "left-stops-hand": ["I15"],
  // a "no" given during such a run is stored, and does not hold the item after it
  "reject-forgotten": ["I3"],
  // the times of a clock that was ahead are put right at a takeover only, and none happens
  "own-deadline-kept": ["I13"],
  "cancel-from-ahead": ["I13"],
  // so is the moment for the next cancel, that this process keeps for itself
  "retry-from-ahead": ["I13"],
  // a used grant that ran out cannot be taken back
  "revoke-refused": ["I16"],
} as const satisfies Record<string, readonly Broken[]>;

export type VariantName = keyof typeof VARIANTS;
export type LaterName = keyof typeof LATER;
export type Variant = VariantName | LaterName | "right";

const ALL: Record<VariantName | LaterName, readonly Broken[]> = { ...VARIANTS, ...LATER };
export const mustBreak = (name: VariantName | LaterName): readonly Broken[] => ALL[name];
