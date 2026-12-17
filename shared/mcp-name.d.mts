export type McpLocalNameProblem = "" | "empty" | "charset" | "reserved";
export const MCP_RESERVED_LOCAL_NAMES: readonly string[];
export function mcpLocalNameProblem(value: unknown): McpLocalNameProblem;
