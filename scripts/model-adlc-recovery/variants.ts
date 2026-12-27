// The broken protocols. Each leaves out one guard and must break the invariant named here.

export type Broken = "I1" | "I2" | "I3" | "I4" | "I5" | "I6" | "I7" | "I8" | "I9" | "I10" | "END";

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
  "holds-from-answers": ["END"],
  // the host lost its whole table, and its new table id is not compared
  "wipe-is-absent": ["I3", "I8"],
  // the table id is compared, but was read before the answer it has to vouch for
  "table-read-first": ["I3", "I8"],
} as const satisfies Record<string, readonly Broken[]>;

export type VariantName = keyof typeof VARIANTS;
export type Variant = VariantName | "right";

export const mustBreak = (name: VariantName): readonly Broken[] => VARIANTS[name];
