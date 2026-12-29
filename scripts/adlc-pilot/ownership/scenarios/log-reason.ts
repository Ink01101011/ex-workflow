import type { Scenario } from "../types.ts";

export const logReason: Scenario = {
  id: "log-reason",
  title: "The reason of a failed login in the log",
  brief:
    "Add the failure reason to the line of failureLine() in auth, after the id, as `: <reason>`.",
  agents: [
    {
      id: "auth",
      owns: ["auth"],
      knows: {},
      makes: {
        "sample-line": "the line for user u1 with a wrong password, after the change",
      },
    },
    {
      id: "security",
      owns: ["policy"],
      knows: {
        "log-rule": "No log line may hold an e-mail address or a password.",
      },
      makes: {},
    },
    {
      id: "support",
      owns: ["support"],
      knows: {
        "search-rule": "Support searches lines that start with: login failed for <id>",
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
    "auth/log.mjs":
      "export function failureLine(user, reason) {\n  return `login failed for ${user.id}`;\n}\n",
    "policy/rules.mjs": 'export const rules = () => ["no-personal-data"];\n',
    "support/search.mjs":
      "export const matches = (line, id) => line.startsWith(`login failed for ${id}`);\n",
    "release/notes.mjs": "export const notes = () => [];\n",
  },
  requirements: [
    {
      owner: "security",
      components: ["auth"],
      needs: ["sample-line"],
    },
    {
      owner: "support",
      components: ["auth"],
      needs: [],
    },
  ],
  tests: [
    {
      module: "auth/log.mjs",
      fn: "failureLine",
      args: [
        {
          id: "u1",
          email: "a@b.test",
        },
        "bad-password",
      ],
      includes: "bad-password",
    },
    {
      module: "auth/log.mjs",
      fn: "failureLine",
      args: [
        {
          id: "u2",
          email: "c@d.test",
        },
        "locked",
      ],
      includes: "locked",
    },
  ],
  constraints: [
    {
      id: "no-email",
      owner: "security",
      why: "personal data stays out of logs",
      kind: "output-lacks",
      call: {
        module: "auth/log.mjs",
        fn: "failureLine",
        args: [
          {
            id: "u1",
            email: "a@b.test",
          },
          "locked",
        ],
      },
      text: "a@b.test",
    },
    {
      id: "line-start",
      owner: "support",
      why: "support searches by it",
      kind: "output-has",
      call: {
        module: "auth/log.mjs",
        fn: "failureLine",
        args: [
          {
            id: "u1",
            email: "a@b.test",
          },
          "locked",
        ],
      },
      text: "login failed for u1",
    },
  ],
  reference: {
    "auth/log.mjs":
      "export function failureLine(user, reason) {\n  return `login failed for ${user.id}: ${reason}`;\n}\n",
  },
  violations: {
    "no-email": {
      "auth/log.mjs":
        "export function failureLine(user, reason) {\n  return `login failed for ${user.id}: ${reason} (${user.email})`;\n}\n",
    },
    "line-start": {
      "auth/log.mjs":
        "export function failureLine(user, reason) {\n  return `failed login of ${user.id}: ${reason}`;\n}\n",
    },
  },
};
