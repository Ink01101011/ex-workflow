// The JSON Schemas of a profile and of a stored plan (docs/adlc/specs/D1-spec.md section 1). They check
// the shape only; `readProfile` checks the rules too. `ex-workflow/schema` does not carry them.
import { PROFILES_DEFINITIONS } from "../schema/generated.ts";
import type { JsonSchemaDocument } from "../schema/types.ts";

const document = (name: string): JsonSchemaDocument => ({
  $schema: "http://json-schema.org/draft-07/schema#",
  $ref: `#/definitions/${name}`,
  definitions: PROFILES_DEFINITIONS,
});

export const profileSchema: JsonSchemaDocument = document("Profile");
export const resolvedPlanSchema: JsonSchemaDocument = document("ResolvedPlan");
