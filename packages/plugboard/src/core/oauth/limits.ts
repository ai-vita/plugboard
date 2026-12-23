// Owner: the OAuth connect issue (#6). Limits of the connect flow.

/**
 * Time allowed for the best-effort tool listing after a connect (auth.md §1.1 step 6), so a slow
 * MCP server cannot hold the browser on the callback. A mutable object so tests can shorten it.
 */
export const toolRefresh = { timeoutMs: 10_000 };
