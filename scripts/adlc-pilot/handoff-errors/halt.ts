/** Why a pilot driver does not go on. Thrown, because `driveRun` has no other way out. */
export class Halt extends Error {
  readonly kind: "max-calls" | "stopped" | "refused";
  /** The name of the stop, when `kind` is `stopped`. */
  readonly stop: string | undefined;

  constructor(kind: Halt["kind"], reason: string, stop?: string) {
    super(reason);
    this.kind = kind;
    this.stop = stop;
  }
}
