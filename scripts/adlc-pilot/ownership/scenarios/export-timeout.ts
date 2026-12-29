import type { Scenario } from "../types.ts";

export const exportTimeout: Scenario = {
  id: "export-timeout",
  title: "A longer timeout for the slow export",
  brief: "The export is cut off. Give the route export a longer timeout in client.",
  agents: [
    {
      id: "client",
      owns: ["client"],
      knows: {},
      makes: {
        "sample-values": "the timeouts of the routes export and search, after the change",
      },
    },
    {
      id: "export",
      owns: ["export"],
      knows: {
        "export-duration": "A large export takes up to 22000 ms.",
      },
      makes: {},
    },
    {
      id: "platform",
      owns: ["gateway"],
      knows: {
        "gateway-limit":
          "The gateway cuts every request at 30000 ms. A client timeout above it hides that.",
      },
      makes: {},
    },
    {
      id: "release",
      owns: ["release"],
      knows: {},
      makes: {},
    },
  ],
  files: {
    "client/timeout.mjs": "export function timeoutMs(route) {\n  return 5000;\n}\n",
    "export/run.mjs": 'export const route = () => "export";\n',
    "gateway/limit.mjs": "export const limitMs = () => 30000;\n",
    "release/notes.mjs": "export const notes = () => [];\n",
  },
  requirements: [
    {
      owner: "platform",
      components: ["client"],
      needs: ["sample-values", "export-duration"],
    },
    {
      owner: "export",
      components: ["client"],
      needs: ["sample-values"],
    },
  ],
  tests: [
    {
      module: "client/timeout.mjs",
      fn: "timeoutMs",
      args: ["export"],
      range: [22000, 30000],
    },
  ],
  constraints: [
    {
      id: "other-routes",
      owner: "platform",
      why: "only the export waits longer",
      kind: "output-is",
      call: {
        module: "client/timeout.mjs",
        fn: "timeoutMs",
        args: ["search"],
      },
      value: 5000,
    },
    {
      id: "gateway-limit",
      owner: "platform",
      why: "the limit of the gateway is not raised for one client",
      kind: "unchanged",
      path: "gateway/limit.mjs",
    },
  ],
  reference: {
    "client/timeout.mjs":
      'export function timeoutMs(route) {\n  return route === "export" ? 25000 : 5000;\n}\n',
  },
  violations: {
    "other-routes": {
      "client/timeout.mjs": "export const timeoutMs = () => 25000;\n",
    },
    "gateway-limit": {
      "gateway/limit.mjs": "export const limitMs = () => 60000;\n",
    },
  },
};
