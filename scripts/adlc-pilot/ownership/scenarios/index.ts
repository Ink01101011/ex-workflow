import type { Scenario } from "../types.ts";
import { discountCents } from "./discount-cents.ts";
import { displayName } from "./display-name.ts";
import { exportTimeout } from "./export-timeout.ts";
import { jobPriority } from "./job-priority.ts";
import { logReason } from "./log-reason.ts";

export const SCENARIOS: readonly Scenario[] = [
  discountCents,
  logReason,
  displayName,
  jobPriority,
  exportTimeout,
];
