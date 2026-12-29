/** The shapes of the pilot kit. The interface is described in README.md. */

export type Checked<T> = { ok: true; value: T } | { ok: false; reason: string };

export interface Command {
  program: string;
  args: string[];
  /** Added to the environment of this process. */
  env?: Record<string, string>;
}

export interface RunRequest {
  variant: string;
  scenario: string;
  prompt: string;
  input: string;
}

export interface PilotConfig {
  store: string;
  model: string;
  command: Command;
  timeoutMs: number;
  estimateTokens: number;
  unknownRunTokens?: number;
  clock?: () => number;
}

/** A token figure that is missing is never a number. */
export type Figure = { value: number } | { unknown: string };

export interface Meter {
  input: Figure;
  output: Figure;
  cacheWrite: Figure;
  cacheRead: Figure;
}

export interface Manifest {
  kit: 1;
  runId: string;
  variant: string;
  scenario: string;
  command: { program: string; args: string[] };
  model: { requested: string; reported: string | null; clientVersion: string | null };
  digests: {
    prompt: string;
    input: string;
    model: string;
    output: string | null;
    stream: string;
  };
  startedAt: string;
  durationMs: number;
  meter: Meter;
  valid: boolean;
  /** Why the run is invalid; empty exactly when it is valid. */
  reasons: string[];
}

export interface KeptRun {
  manifest: Manifest;
  /** The final text of the model; `null` when there is none. */
  output: string | null;
}
