/**
 * Client-compatibility detection.
 *
 * Some MCP clients do not implement the `resources` capability, so the
 * `resource_link` this server returns for large auto-cached responses is
 * unreadable to them — it surfaces as opaque "binary data", the model assumes
 * a different approach is needed, and the agent retries in a loop, re-fetching
 * large payloads and burning tokens.
 *
 * The clearest documented case is Snowflake Cortex: both the Snowflake-managed
 * MCP server and external MCP connectors "support tool capabilities only.
 * Resources, prompts, roots, notifications, version negotiations, lifecycle
 * phases, and sampling are not supported."
 *   https://docs.snowflake.com/en/user-guide/snowflake-cortex/cortex-agents-mcp-connectors
 *
 * Note: MCP has no client-declared `resources` capability to inspect (resources
 * is a *server* capability), so we cannot negotiate this from
 * `getClientCapabilities()`. The only signal available at `initialize` is the
 * client's `clientInfo` (name/version), so we match known resource-less clients
 * by name. This is a heuristic; the `COALESCE_MCP_INLINE_RESPONSES` env var is
 * the authoritative override in either direction for clients we do not yet
 * recognise.
 */

/**
 * Name patterns for MCP clients known not to support the `resources`
 * capability. Matched case-insensitively against `clientInfo.name`. Extend this
 * list as more resource-less clients are identified.
 */
export const RESOURCE_LESS_CLIENT_PATTERNS: readonly RegExp[] = [
  /cortex/i,
  /snowflake/i,
];

/**
 * True when the connected client's reported name matches a known resource-less
 * client. Returns false for unknown/absent names — unknown clients keep the
 * default (resource-link) behaviour unless the operator opts in via env.
 */
export function isResourceLessClient(clientName: string | undefined | null): boolean {
  if (!clientName) return false;
  return RESOURCE_LESS_CLIENT_PATTERNS.some((pattern) => pattern.test(clientName));
}
