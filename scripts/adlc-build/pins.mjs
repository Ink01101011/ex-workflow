// The one compiler that a build may use. A new version is a new pin, never a fallback.
//
// `integrity` is what the npm registry gives for `@crabpot/cli-<platform>@<version>` (read 2026-12-29).
// `binary` is the sha256 of `bin/crabpot` inside that tarball. A platform without `binary` was never
// run here, so a build on it is refused. `helper` is the sha256 of the output of `--emit-runtime`.
export const COMPILER = {
  name: "crabpot",
  version: "1.0.0",
  helper: "d030330f16a8e00a2f60127e793a779f7fb5202922604438993a66bb9a213262",
  platforms: {
    "darwin-arm64": {
      binary: "fdc667ad63bccc7f42f1f787fa8342a3bcba88c55370a95c637005144f7616ae",
      integrity:
        "sha512-89o8bGzwmXis7T804ye6NkRWJ/+gVtsPIYnRieUyr5wn3FY7JjZG7RBBooVAhsgxP9OCAsPFpmeXglsSh9MaXg==",
    },
    "linux-x64": {
      integrity:
        "sha512-Fq78vSd7ZKYPKussjJNjtCcmgi8qOhu9wPIP7UGzbAaTXcTX3jhb8L5ieueUIgYZjy9GwQijL84o8qdz5yEUzg==",
    },
    "linux-arm64": {
      integrity:
        "sha512-RpJum+gJa9i159+QHrucPG2mPIJyQ3I1J/HpzdZuSoLT7dWP1c5tjQNZl93ghmVEzIHN5IzpViBcnrc/VM+3Nw==",
    },
  },
};

/** Licences that an artifact or a package below it may have. Another one is a decision of the owner. */
export const LICENCES = ["MIT"];
