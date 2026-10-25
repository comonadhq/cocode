// Previous product names for data that already exists on disk or in a browser.
// Rewriting the keys would hide saved connections, grants, and checkpoint refs.

export const LEGACY_CONNECTION_CATALOG_KEY = "t3code.connection-catalog.v1";
export const LEGACY_CONNECTIONS_STORAGE_KEY = "t3code.connections";
export const LEGACY_CONNECTION_DATABASE_NAME = "t3code:connection-runtime";
export const LEGACY_ROUTING_KEY_PREFIX = "t3code:github-routing:";
export const LEGACY_ROUTING_CHANGED_KEY = "t3code:github-routing-changed";
export const ORCHESTRATION_CHECKPOINT_REFS_PREFIX = "refs/t3code/orchestration-v2/checkpoints";
export const THREAD_CHECKPOINT_REFS_PREFIX = "refs/t3code/checkpoints";
export const LEGACY_WORKTREE_BRANCH_PREFIX = "t3";
export const LEGACY_WORKTREE_PRODUCT_BRANCH = "t3code";
export const UPSTREAM_REPOSITORY_NAME = "t3code";
export const LEGACY_MCP_SERVER_NAMES = ["t3-code", "t3_code", "t3code"] as const;
// Pi still registers this snake-case namespace from older MCP configs.
export const LEGACY_PI_MCP_HIDDEN_PREFIX = "mcp__t3_code__";
export const LEGACY_MCP_NAMESPACE_PATTERN = "cocode-code|t3-code|t3_code|t3code|cocode";
export const LEGACY_MCP_PREFIX_PATTERN = "cocode[-_ ]?code|t3[-_ ]?code|cocode";
export const LEGACY_MCP_THREAD_PREFIX = /^(?:cocode-|t3-code-)/i;
export const LEGACY_ELECTRON_PROFILE_DIRECTORY = "t3code";
export const LEGACY_ELECTRON_PROFILE_V2_DIRECTORY = "t3code-v2";
export const LEGACY_ELECTRON_PROFILE_ALPHA_DIRECTORY = "T3 Code (Alpha)";
export const LEGACY_ELECTRON_PROFILE_DEV_DIRECTORY = "T3 Code (Dev)";
export const LEGACY_APP_SCHEME = "t3code";
export const LEGACY_APP_SCHEME_ALTERNATION = `cocode|${LEGACY_APP_SCHEME}`;
