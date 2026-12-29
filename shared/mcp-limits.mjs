// Shared MCP bounds used by bridge validation/projection and the UI.
// Keep one authority so the client never truncates a value before submitting.
export const MCP_NAME_MAX = 256
export const MCP_LOCAL_NAME_MAX = 4096
export const MCP_VERSION_MAX = 128
export const MCP_SOURCE_MAX = 1024
export const MCP_DESCRIPTION_MAX = 4096
export const MCP_ERROR_MAX = 1024
export const MCP_TAG_MAX = 512
export const MCP_CURSOR_MAX = 8192
export const MCP_QUERY_MAX = 256
export const MCP_PLAN_URL_MAX = 1024
export const MCP_WARNING_MAX = 512
export const MCP_WARNINGS_MAX = 16
export const MCP_SOURCE_LIMIT = 64
export const MCP_MARKET_PAGE_SIZE = 30
export const MCP_CONFIG_MAX_BYTES = 8 * 1024 * 1024
export const MCP_REGISTRY_BODY_MAX_BYTES = 2 * 1024 * 1024
export const MCP_REGISTRY_TIMEOUT_MS = 15_000
export const MCP_REGISTRY_CONNECT_TIMEOUT_MS = 5_000
export const MCP_DOCTOR_MAX_DEPTH = 8
export const MCP_DOCTOR_MAX_NODES = 256
export const MCP_CHECK_CONCURRENCY = 3
export const MCP_CHECK_DEADLINE_MS = 20_000
export const MCP_TAG_TTL_MS = 30 * 60 * 1000
export const MCP_CURSOR_TTL_MS = 10 * 60 * 1000
export const MCP_TAG_SNAPSHOT_LIMIT = 128
export const MCP_CURSOR_HANDLE_LIMIT = 128
