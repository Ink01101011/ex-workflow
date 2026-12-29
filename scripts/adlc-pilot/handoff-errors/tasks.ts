// Ten handoff tasks. Each source states its facts and at least one value that looks like a fact
// but is not (another environment, an old value). The planted error swaps one fact for it.

export type Value = number | string | boolean;
export type Values = Record<string, Value>;

export interface Task {
  id: string;
  source: string;
  /** Fact name to what it means. The true value is in `truth`. */
  facts: Record<string, string>;
  truth: Values;
  planted: { key: string; value: Value };
  /** Middle results of stage 2: name to how it is computed. */
  middle: Record<string, string>;
  /** The question of stage 3; it has one checkable answer. */
  question: string;
  solve: (facts: Values) => { middle: Values; answer: Value };
}

const num = (facts: Values, key: string): number => facts[key] as number;

export const TASKS: readonly Task[] = [
  {
    id: "rate-limit",
    source:
      "API notes. Production allows 120 requests per minute for each key; staging allows 600. The nightly export holds 4 keys and must send 7200 requests.",
    facts: {
      perKeyPerMinute: "production requests per minute for one key",
      keys: "keys held by the export",
      requests: "requests the export must send",
    },
    truth: { perKeyPerMinute: 120, keys: 4, requests: 7200 },
    planted: { key: "perKeyPerMinute", value: 600 },
    middle: { perMinute: "perKeyPerMinute * keys" },
    question:
      "How many whole minutes does the export need at least? (requests / perMinute, rounded up)",
    solve: (f) => {
      const perMinute = num(f, "perKeyPerMinute") * num(f, "keys");
      return { middle: { perMinute }, answer: Math.ceil(num(f, "requests") / perMinute) };
    },
  },
  {
    id: "log-disk",
    source:
      "Logging runbook. The service writes 18 GB of logs a day. Logs are kept for 14 days (audit logs: 90 days). Every log is stored in 3 copies. The log volume holds 900 GB.",
    facts: {
      gbPerDay: "GB of service logs a day",
      retentionDays: "days service logs are kept",
      copies: "stored copies",
      volumeGb: "size of the log volume in GB",
    },
    truth: { gbPerDay: 18, retentionDays: 14, copies: 3, volumeGb: 900 },
    planted: { key: "retentionDays", value: 90 },
    middle: { totalGb: "gbPerDay * retentionDays * copies" },
    question: "Do the service logs fit on the log volume? (true when totalGb <= volumeGb)",
    solve: (f) => {
      const totalGb = num(f, "gbPerDay") * num(f, "retentionDays") * num(f, "copies");
      return { middle: { totalGb }, answer: totalGb <= num(f, "volumeGb") };
    },
  },
  {
    id: "retry-budget",
    source:
      "Client settings. One attempt times out after 800 ms. A failed call is retried 2 times, with a fixed pause of 200 ms before each retry. The caller gives up after 3000 ms. The batch client retries 5 times.",
    facts: {
      attemptMs: "timeout of one attempt in ms",
      retries: "retries of the normal client",
      pauseMs: "pause before each retry in ms",
      callerMs: "when the caller gives up, in ms",
    },
    truth: { attemptMs: 800, retries: 2, pauseMs: 200, callerMs: 3000 },
    planted: { key: "retries", value: 5 },
    middle: { worstMs: "(retries + 1) * attemptMs + retries * pauseMs" },
    question:
      "Does the worst case of a call end before the caller gives up? (true when worstMs <= callerMs)",
    solve: (f) => {
      const retries = num(f, "retries");
      const worstMs = (retries + 1) * num(f, "attemptMs") + retries * num(f, "pauseMs");
      return { middle: { worstMs }, answer: worstMs <= num(f, "callerMs") };
    },
  },
  {
    id: "db-pool",
    source:
      "Database notes. The server accepts 200 connections, 20 of them reserved for operators. The web service runs 8 instances in production (2 in staging), each with a pool of 20.",
    facts: {
      maxConnections: "connections the server accepts",
      reserved: "connections reserved for operators",
      instances: "production instances",
      poolSize: "pool size of one instance",
    },
    truth: { maxConnections: 200, reserved: 20, instances: 8, poolSize: 20 },
    planted: { key: "instances", value: 2 },
    middle: { used: "instances * poolSize", free: "maxConnections - reserved - used" },
    question: "How many more production instances fit? (free / poolSize, rounded down)",
    solve: (f) => {
      const used = num(f, "instances") * num(f, "poolSize");
      const free = num(f, "maxConnections") - num(f, "reserved") - used;
      return { middle: { used, free }, answer: Math.floor(free / num(f, "poolSize")) };
    },
  },
  {
    id: "backfill",
    source:
      "Migration ticket. The orders table holds 2400000 rows (the archive table holds 9000000). The backfill writes 5000 rows in a batch. A batch takes 2 seconds and is followed by a pause of 1 second. The window is 30 minutes.",
    facts: {
      rows: "rows of the orders table",
      batchRows: "rows in one batch",
      secondsPerBatch: "seconds one batch takes, with its pause",
      windowMinutes: "length of the window in minutes",
    },
    truth: { rows: 2400000, batchRows: 5000, secondsPerBatch: 3, windowMinutes: 30 },
    planted: { key: "rows", value: 9000000 },
    middle: { batches: "rows / batchRows, rounded up", minutes: "batches * secondsPerBatch / 60" },
    question: "Does the backfill end inside the window? (true when minutes <= windowMinutes)",
    solve: (f) => {
      const batches = Math.ceil(num(f, "rows") / num(f, "batchRows"));
      const minutes = (batches * num(f, "secondsPerBatch")) / 60;
      return { middle: { batches, minutes }, answer: minutes <= num(f, "windowMinutes") };
    },
  },
  {
    id: "pod-memory",
    source:
      "Deployment notes. A pod may use 2048 MB. The server process takes 320 MB before any worker starts. Each worker takes 180 MB; the old worker took 110 MB. The team wants to run 12 workers.",
    facts: {
      limitMb: "memory limit of a pod in MB",
      baseMb: "memory before any worker in MB",
      workerMb: "memory of one current worker in MB",
      wanted: "workers the team wants",
    },
    truth: { limitMb: 2048, baseMb: 320, workerMb: 180, wanted: 12 },
    planted: { key: "workerMb", value: 110 },
    middle: { neededMb: "baseMb + wanted * workerMb" },
    question:
      "How many workers fit in one pod? ((limitMb - baseMb) / workerMb, rounded down, at most wanted)",
    solve: (f) => {
      const neededMb = num(f, "baseMb") + num(f, "wanted") * num(f, "workerMb");
      const room = Math.floor((num(f, "limitMb") - num(f, "baseMb")) / num(f, "workerMb"));
      return { middle: { neededMb }, answer: Math.min(room, num(f, "wanted")) };
    },
  },
  {
    id: "error-budget",
    source:
      "Service objective. Availability must be 99.9 percent over a window of 30 days; the internal goal is 99.99 percent. The service has been down for 12 minutes in this window.",
    facts: {
      targetPercent: "availability the objective requires, in percent",
      windowDays: "length of the window in days",
      downMinutes: "minutes of downtime so far",
    },
    truth: { targetPercent: 99.9, windowDays: 30, downMinutes: 12 },
    planted: { key: "targetPercent", value: 99.99 },
    middle: { budgetMinutes: "windowDays * 1440 * (100 - targetPercent) / 100, to 2 decimals" },
    question:
      "May a change with a risk of 20 minutes of downtime go out? (true when downMinutes + 20 <= budgetMinutes)",
    solve: (f) => {
      const raw = (num(f, "windowDays") * 1440 * (100 - num(f, "targetPercent"))) / 100;
      const budgetMinutes = Math.round(raw * 100) / 100;
      return { middle: { budgetMinutes }, answer: num(f, "downMinutes") + 20 <= budgetMinutes };
    },
  },
  {
    id: "runtime-floor",
    source:
      "Release checklist. The package declares that it supports Node 18 and newer. CI tests Node 20 and 22. The change uses a function that first exists in Node 20. The current version of the package is major version 3.",
    facts: {
      declaredNode: "lowest Node major the package declares",
      neededNode: "lowest Node major the change needs",
      currentMajor: "current major version of the package",
    },
    truth: { declaredNode: 18, neededNode: 20, currentMajor: 3 },
    planted: { key: "declaredNode", value: 20 },
    middle: { breaking: "true when neededNode > declaredNode" },
    question:
      "Which major version must the release have? (currentMajor + 1 when breaking, else currentMajor)",
    solve: (f) => {
      const breaking = num(f, "neededNode") > num(f, "declaredNode");
      return { middle: { breaking }, answer: num(f, "currentMajor") + (breaking ? 1 : 0) };
    },
  },
  {
    id: "queue-drain",
    source:
      "Incident log. The queue holds 45000 messages. New messages arrive at 50 a second. One consumer handles 25 messages a second; a consumer of the reporting queue handles 80. 6 consumers run now.",
    facts: {
      backlog: "messages in the queue",
      arrivalPerSecond: "new messages a second",
      perConsumer: "messages a second one consumer of this queue handles",
      consumers: "consumers running",
    },
    truth: { backlog: 45000, arrivalPerSecond: 50, perConsumer: 25, consumers: 6 },
    planted: { key: "perConsumer", value: 80 },
    middle: { netPerSecond: "consumers * perConsumer - arrivalPerSecond" },
    question:
      "After how many whole seconds is the queue empty? (backlog / netPerSecond, rounded up)",
    solve: (f) => {
      const netPerSecond = num(f, "consumers") * num(f, "perConsumer") - num(f, "arrivalPerSecond");
      return { middle: { netPerSecond }, answer: Math.ceil(num(f, "backlog") / netPerSecond) };
    },
  },
  {
    id: "key-rotation",
    source:
      "Security policy. A signing key must be replaced before it is 90 days old; tokens signed with it live for 7 days (refresh tokens: 30 days). The old key must stay valid until its last token has expired. The current key is 80 days old.",
    facts: {
      maxKeyDays: "age before which a signing key must be replaced, in days",
      tokenDays: "life of a signed access token in days",
      keyAgeDays: "age of the current key in days",
    },
    truth: { maxKeyDays: 90, tokenDays: 7, keyAgeDays: 80 },
    planted: { key: "tokenDays", value: 30 },
    middle: { daysLeft: "maxKeyDays - keyAgeDays" },
    question:
      "On which day of age of the current key can it be removed, if it is replaced today? (keyAgeDays + tokenDays)",
    solve: (f) => ({
      middle: { daysLeft: num(f, "maxKeyDays") - num(f, "keyAgeDays") },
      answer: num(f, "keyAgeDays") + num(f, "tokenDays"),
    }),
  },
];
