import type { Command } from "./types.ts";

/**
 * One text-only run: no tools, no MCP server, no user, project or local settings. The prompt
 * goes in on stdin, so no prompt is ever read as a flag.
 */
export const claudeCommand = (model: string): Command => ({
  program: "claude",
  args: [
    "-p",
    "--tools",
    "",
    "--strict-mcp-config",
    "--setting-sources",
    "",
    "--disable-slash-commands",
    "--no-session-persistence",
    "--model",
    model,
    "--output-format",
    "stream-json",
    "--verbose",
  ],
  env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" },
});
