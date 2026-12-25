const boundedRetryAfter = (value) =>
  Number.isInteger(value) && value >= 0 && value <= 300 ? value : undefined

export class HttpError extends Error {
  constructor(status, message, code, options) {
    super(message, options)
    this.status = status
    this.code = code
    const retryAfter = boundedRetryAfter(options?.retryAfter)
    if (retryAfter !== undefined) this.retryAfter = retryAfter
  }
}

export function messageOf(error) {
  return String(error?.message || 'Peri 请求失败')
    .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
    .slice(0, 1024)
}

const exposedCodes = new Set([
  'PERI_SCOPE', 'PERI_SESSION', 'INPUT_REJECTED', 'TURN_FAILED',
  'invalid_input', 'unknown_agent',
  'mcp_config_read_only', 'mcp_session_unsupported',
  'mcp_server_not_found', 'mcp_market_not_found',
  'mcp_session_not_live', 'mcp_name_conflict', 'mcp_config_conflict',
  'mcp_plan_changed', 'mcp_write_busy',
  'mcp_not_installable', 'mcp_market_rate_limited',
  'mcp_not_registry_managed', 'mcp_custom_policy', 'mcp_install_method_changed',
  'mcp_doctor_unavailable', 'mcp_doctor_timeout',
  'mcp_market_unavailable', 'mcp_market_bad_response', 'mcp_catalog_unavailable',
  'mcp_config_unavailable', 'mcp_market_disabled',
  'mcp_market_timeout', 'mcp_catalog_timeout', 'mcp_write_outcome_unknown',
  'mcp_mini_unsupported', 'mcp_mini_auth_failed', 'mcp_mini_unavailable',
  'mcp_mini_timeout', 'mcp_mini_bad_response', 'mcp_mini_error',
  'workspace_conflict', 'workspace_unreadable',
  'clone_in_progress', 'git_target_unsafe', 'worktree_conflict', 'worktree_busy', 'worktree_failed', 'worktree_timeout',
])

// Only expose error codes with a defined client recovery path.
export function errorBody(error) {
  const result = { error: messageOf(error) }
  if (exposedCodes.has(error?.code)) result.code = error.code
  if (error?.code === 'workspace_unreadable' && typeof error.raw === 'string') result.raw = error.raw
  const retryAfter = boundedRetryAfter(error?.retryAfter)
  if (retryAfter !== undefined) result.retryAfter = retryAfter
  return result
}
