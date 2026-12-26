/** An item that a role works on now, or one end of a transition at which it does. */
export const atWork = (at: { status?: unknown } | undefined): boolean =>
  at?.status === "in_progress";
