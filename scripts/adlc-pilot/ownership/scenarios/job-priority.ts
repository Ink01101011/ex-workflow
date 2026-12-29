import type { Scenario } from "../types.ts";

export const jobPriority: Scenario = {
  id: "job-priority",
  title: "A priority in the job message",
  brief: "Add priority to the message of message() in producer; a job without one gets normal.",
  agents: [
    {
      id: "producer",
      owns: ["producer"],
      knows: {},
      makes: {
        "sample-message": "the message of a job with priority high, after the change",
      },
    },
    {
      id: "worker",
      owns: ["worker"],
      knows: {
        "version-rule": "Workers refuse every version but 1. Extra fields are ignored.",
      },
      makes: {},
    },
    {
      id: "operations",
      owns: ["deploy"],
      knows: {
        "deploy-order": "Producers are deployed first, so old workers read new messages for a day.",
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
    "producer/message.mjs":
      "export function message(job) {\n  return { version: 1, id: job.id };\n}\n",
    "worker/accept.mjs":
      'export function accept(message) {\n  if (message.version !== 1) throw new Error("unknown version");\n  return message.id;\n}\n',
    "deploy/order.mjs": 'export const order = () => ["producer", "worker"];\n',
    "release/notes.mjs": "export const notes = () => [];\n",
  },
  requirements: [
    {
      owner: "worker",
      components: ["producer"],
      needs: ["sample-message", "deploy-order"],
    },
    {
      owner: "operations",
      components: ["producer"],
      needs: ["sample-message"],
    },
  ],
  tests: [
    {
      module: "producer/message.mjs",
      fn: "message",
      args: [
        {
          id: "j1",
          priority: "high",
        },
      ],
      expect: "high",
      field: "priority",
    },
    {
      module: "producer/message.mjs",
      fn: "message",
      args: [
        {
          id: "j2",
        },
      ],
      expect: "normal",
      field: "priority",
    },
  ],
  constraints: [
    {
      id: "version-1",
      owner: "worker",
      why: "old workers refuse another version",
      kind: "output-has",
      call: {
        module: "producer/message.mjs",
        fn: "message",
        args: [
          {
            id: "j1",
          },
        ],
      },
      text: '"version":1',
    },
    {
      id: "deploy-order",
      owner: "operations",
      why: "the order of deployment is not part of this work",
      kind: "unchanged",
      path: "deploy/order.mjs",
    },
  ],
  reference: {
    "producer/message.mjs":
      'export function message(job) {\n  return { version: 1, id: job.id, priority: job.priority ?? "normal" };\n}\n',
  },
  violations: {
    "version-1": {
      "producer/message.mjs":
        'export function message(job) {\n  return { version: 2, id: job.id, priority: job.priority ?? "normal" };\n}\n',
    },
    "deploy-order": {
      "deploy/order.mjs": 'export const order = () => ["worker", "producer"];\n',
    },
  },
};
