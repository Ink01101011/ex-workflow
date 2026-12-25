import path from "node:path";

export const WORKFLOW_DIR = ".workflow";

export function statePath(root: string): string {
  return path.join(root, WORKFLOW_DIR, "state.json");
}
