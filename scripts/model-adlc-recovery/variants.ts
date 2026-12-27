// The broken protocols. Each leaves out one guard and must break the invariant named here.

export type Broken = "I1" | "I2" | "I3" | "I4" | "I5" | "I6" | "I7" | "I8" | "I9" | "I10" | "END";

/** The table of section 10 of the spec. */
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
} as const satisfies Record<string, readonly Broken[]>;

/**
 * Not in the table: C3-spec.md as it was written at 82a76ae, one point each. Taken literally, each
 * breaks an invariant, so the right protocol of this model is the spec with these four repaired.
 */
export const FINDINGS = {
  // section 5 and X37: an attempt that `left` is charged, and nobody is asked; repaired: asked as D4
  "left-not-asked": ["I3"],
  // section 1: `absent` is "no trace of it", also when the host lost its table;
  // repaired: such a host says `unknown` and refuses the start
  "forget-is-absent": ["I3", "I8"],
  // section 7, "Unknown attempts": sealed later, so it never ran, and its charge stays; repaired:
  // the line goes to 0
  "sealed-stays-charged": ["I8"],
  // section 4: the runner supervises the holds its calls returned, and renews by holder id;
  // repaired: it reads its holds from the record
  "holds-from-answers": ["END"],
} as const satisfies Record<string, readonly Broken[]>;

export type VariantName = keyof typeof VARIANTS | keyof typeof FINDINGS;
export type Variant = VariantName | "right";

export const mustBreak = (name: VariantName): readonly Broken[] =>
  ({ ...VARIANTS, ...FINDINGS })[name];
