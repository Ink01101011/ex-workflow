import { checks } from "./checks.ts";
import { claims } from "./claims.ts";
import type { DriveModule } from "./hooks.ts";
import { review } from "./review.ts";
import { usage } from "./usage.ts";
import { workspace } from "./workspace.ts";

/** The rule modules, in the order their hooks run (spec 33.3). */
export const MODULES: readonly DriveModule[] = [claims, usage, workspace, checks, review];
