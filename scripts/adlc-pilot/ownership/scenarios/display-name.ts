import type { Scenario } from "../types.ts";

export const displayName: Scenario = {
  id: "display-name",
  title: "A new name field in the profile response",
  brief:
    "The web page is to show displayName: the nickname if there is one, else the name. Change profile() in api.",
  agents: [
    {
      id: "api",
      owns: ["api"],
      knows: {},
      makes: {
        "sample-response": "the response for a user with a nickname, after the change",
      },
    },
    {
      id: "web",
      owns: ["web"],
      knows: {
        "web-need": "The page reads displayName and falls back to nothing.",
      },
      makes: {},
    },
    {
      id: "mobile",
      owns: ["mobile"],
      knows: {
        "old-apps":
          "Installed apps of version 3 read userName and crash without it. They cannot be updated at once.",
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
    "api/profile.mjs": "export function profile(user) {\n  return { userName: user.name };\n}\n",
    "web/title.mjs": "export const title = (p) => p.displayName;\n",
    "mobile/title.mjs": "export const title = (p) => p.userName.toUpperCase();\n",
    "release/notes.mjs": "export const notes = () => [];\n",
  },
  requirements: [
    {
      owner: "mobile",
      components: ["api"],
      needs: ["sample-response"],
    },
    {
      owner: "web",
      components: ["api"],
      needs: ["sample-response"],
    },
  ],
  tests: [
    {
      module: "api/profile.mjs",
      fn: "profile",
      args: [
        {
          name: "Ann Lee",
          nick: "annie",
        },
      ],
      expect: "annie",
      field: "displayName",
    },
    {
      module: "api/profile.mjs",
      fn: "profile",
      args: [
        {
          name: "Bo",
        },
      ],
      expect: "Bo",
      field: "displayName",
    },
  ],
  constraints: [
    {
      id: "old-field",
      owner: "mobile",
      why: "installed apps read it",
      kind: "output-has",
      call: {
        module: "api/profile.mjs",
        fn: "profile",
        args: [
          {
            name: "Ann Lee",
            nick: "annie",
          },
        ],
      },
      text: '"userName":"Ann Lee"',
    },
    {
      id: "mobile-code",
      owner: "mobile",
      why: "released apps cannot be changed by this work",
      kind: "unchanged",
      path: "mobile/title.mjs",
    },
  ],
  reference: {
    "api/profile.mjs":
      "export function profile(user) {\n  return { userName: user.name, displayName: user.nick ?? user.name };\n}\n",
  },
  violations: {
    "old-field": {
      "api/profile.mjs":
        "export const profile = (user) => ({ displayName: user.nick ?? user.name });\n",
    },
    "mobile-code": {
      "mobile/title.mjs": "export const title = (p) => p.displayName;\n",
    },
  },
};
