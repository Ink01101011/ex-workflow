/** The weight when it is a number above 0; a state of an older release may hold another. */
export function validWeight(weight: number | undefined): number | undefined {
  return Number.isFinite(weight) && weight! > 0 ? weight : undefined;
}
