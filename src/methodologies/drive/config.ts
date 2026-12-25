import { fail } from "../../core/errors.ts";
import type { ChecksConfig } from "./checks.ts";
import type { ClaimsConfig } from "./claims.ts";
import { is, recordCheck, type FieldCheck } from "./fields.ts";
import type { DriveModule } from "./hooks.ts";
import { MODULES } from "./modules.ts";
import type { ReviewConfig } from "./review.ts";
import type { UsageConfig } from "./usage.ts";
import type { WorkspaceConfig } from "./workspace.ts";

export interface DriveConfig {
  /** Units that may run at once; no limit when left out. */
  concurrency?: number;
  /** Working agreements the job may hold; default 20. */
  maxAgreements?: number;
  claims?: ClaimsConfig;
  usage?: UsageConfig;
  workspace?: WorkspaceConfig;
  checks?: ChecksConfig;
  review?: ReviewConfig;
}
/** The config as the state stores it: defaults filled in. */
export type ResolvedDriveConfig = Required<Omit<DriveConfig, "concurrency">> &
  Pick<DriveConfig, "concurrency">;

const MAX_AGREEMENTS = 20;

export function resolveDriveConfig(
  modules: readonly DriveModule[],
  raw: unknown,
): ResolvedDriveConfig {
  const checks: Record<string, FieldCheck> = { concurrency: is.count, maxAgreements: is.count };
  for (const m of modules) checks[m.id] = recordCheck(m.config);
  const problem = recordCheck(checks)(raw);
  if (problem !== undefined)
    fail(
      "config-invalid",
      `drive config${problem}`,
      'pass e.g. { "concurrency": 4, "maxAgreements": 20 }; every key may be left out',
    );
  const given = structuredClone(raw) as Record<string, unknown>;
  const out: Record<string, unknown> = { maxAgreements: MAX_AGREEMENTS, ...given };
  for (const m of modules)
    out[m.id] = { ...structuredClone(m.defaults), ...(given[m.id] as object | undefined) };
  return out as unknown as ResolvedDriveConfig;
}

export function validateDriveConfig(raw: unknown): ResolvedDriveConfig {
  return resolveDriveConfig(MODULES, raw);
}
