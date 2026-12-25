[Guide](README.md)

# JSON Schema

`ex-workflow/schema` exports draft-07 documents generated from the TypeScript types, plus a dependency-free validator:

`workflowStateSchema`, `roleSchema`, `newItemSchema`, `itemPatchSchema`, `handoffSchema`, `scrumConfigSchema`, `kanbanConfigSchema`, `waterfallConfigSchema`, `investigationConfigSchema`, `experimentationConfigSchema`, `driveStateSchema`

```ts
import { assertValid, validate, handoffSchema } from "ex-workflow/schema";

const errors = validate(handoffSchema, JSON.parse(raw));          // SchemaError[] with JSON-pointer paths
assertValid(handoffSchema, JSON.parse(raw), "inbox/CART.json");   // throws WorkflowError("invalid-input")
```

The CLI validates state, role manifests, items, patches and handoffs with these documents before acting, and `saveState` validates before writing. They are standard JSON Schema, so editors and ajv read them too. Equal parts of a document are one shared object: clone a document before you change it.
