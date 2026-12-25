import {
  CORE_DEFINITIONS,
  DRIVE_DEFINITIONS,
  KANBAN_DEFINITIONS,
  SCRUM_DEFINITIONS,
  WATERFALL_DEFINITIONS,
  INVESTIGATION_DEFINITIONS,
  EXPERIMENTATION_DEFINITIONS,
} from "./generated.ts";
import type { JsonSchema, JsonSchemaDocument } from "./types.ts";

export const DRAFT_07 = "http://json-schema.org/draft-07/schema#";

function document(name: string, definitions: Record<string, JsonSchema>): JsonSchemaDocument {
  return { $schema: DRAFT_07, $ref: `#/definitions/${name}`, definitions };
}

/** `.workflow/state.json` */
export const workflowStateSchema = document("WorkflowState", CORE_DEFINITIONS);
/** a role manifest (`.workflow/roles/*.json`, `exwf role add`) */
export const roleSchema = document("Role", CORE_DEFINITIONS);
/** `exwf add <item.json>` */
export const newItemSchema = document("NewItem", CORE_DEFINITIONS);
/** `exwf edit <id> <patch.json>` */
export const itemPatchSchema = document("ItemPatch", CORE_DEFINITIONS);
/** `exwf complete <id> <handoff.json>` */
export const handoffSchema = document("Handoff", CORE_DEFINITIONS);
/** `exwf init scrum --config` / the scrum-master policy.json */
export const scrumConfigSchema = document("ScrumConfig", SCRUM_DEFINITIONS);
export const kanbanConfigSchema = document("KanbanConfig", KANBAN_DEFINITIONS);
export const waterfallConfigSchema = document("WaterfallConfig", WATERFALL_DEFINITIONS);
export const investigationConfigSchema = document("InvestigationConfig", INVESTIGATION_DEFINITIONS);
export const experimentationConfigSchema = document(
  "ExperimentationConfig",
  EXPERIMENTATION_DEFINITIONS,
);
/**
 * The state of a `drive` job: `workflowStateSchema` with `drive` as the only methodology, and with
 * its config and `ext.drive` checked too. Pure: who does not import it does not carry it.
 */
export const driveStateSchema: JsonSchemaDocument = /* @__PURE__ */ (() => {
  const { WorkflowState: state, WorkflowExt: records } = CORE_DEFINITIONS as Record<
    string,
    JsonSchema
  >;
  const config = { $ref: "#/definitions/DriveConfig" };
  const drive = { $ref: "#/definitions/DriveState" };
  return document("WorkflowState", {
    ...CORE_DEFINITIONS,
    ...DRIVE_DEFINITIONS,
    MethodologyName: { type: "string", const: "drive" },
    WorkflowState: { ...state, properties: { ...state!.properties, config } },
    WorkflowExt: { ...records, properties: { ...records!.properties, drive } },
  });
})();

export { validate, assertValid } from "./validate.ts";
export type { JsonSchema, JsonSchemaDocument, SchemaError } from "./types.ts";
