import { createHash } from "node:crypto";

export const digestText = (text: string): string =>
  `sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;
