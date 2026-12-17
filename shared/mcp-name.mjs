// Keep UI preflight and bridge admission aligned with Peri's
// validate_global_mcp_instance_name: ASCII alphanumeric / _ / -, non-empty,
// no length limit, and no builtin reserved names (ASCII case-insensitive).
export const MCP_RESERVED_LOCAL_NAMES = Object.freeze([
  'peri', 'workspace', 'web', 'artifact', 'cron', 'monitor', 'workflow', 'kanban',
])

export function mcpLocalNameProblem(value) {
  if (typeof value !== 'string' || value.length === 0) return 'empty'
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return 'charset'
  if (MCP_RESERVED_LOCAL_NAMES.includes(value.toLowerCase())) return 'reserved'
  return ''
}
