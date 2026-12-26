# MCP connections

**English** · [Français](../mcp.md) · [← Back to README](../../README.md)

Open **Preferences → Tools → Manage MCPs** on the PC or in remote Studio with full control. The manager uses **Prime Agent** native configuration: connections are shared across projects on the PC.

## Add a connection

Choose **Add an MCP**, give it a unique name, then select its transport.

| Transport | Configuration                                                                                                                                                                                                     |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **HTTP**  | The MCP endpoint address, such as `https://service.example/mcp`. Authentication can be anonymous, use a direct token (secret stored as a private header), use a variable containing a Bearer token, or use OAuth. |
| **stdio** | The executable installed on the PC, its arguments (one per line, without shell quotes), and its absolute working directory if needed.                                                                             |

A stdio server runs on the **PC hosting Prime Agent**, even when configured from a phone. Saving does not execute it. **Test** launches it in a separate process, hidden on Windows, then closes it after tool discovery. Install the required executable on the PC first; Studio does not download servers for you.

For an environment variable, enter its **name**, not its value: `MY_SERVICE_TOKEN` for HTTP, or `TOKEN=MY_SERVICE_TOKEN` in the stdio area. The variable must be available in the Studio process environment and in new Prime Agent sessions. A variable defined after startup may require a restart, once agents finish. Missing variable names appear in the list. If you paste a token into this field by mistake, the manager offers to switch to **Direct token** mode.

**Direct token** mode stores the secret as a private `Authorization: Bearer` HTTP header: it is never shown again or returned to the browser. Leave the field empty when editing to keep the secret. Optional address parameters (for example `?read_only=true&project_ref=…` on Supabase) stay private and are kept while the displayed address is unchanged.

Advanced options set startup and call timeouts, an allowlist of tools, a denylist of tools, and HTTP headers. An empty allowlist permits **no tools**. Without an allowlist, all tools except denied ones remain available.

## Test and manage

**Test** uses the real MCP client from Prime Agent’s Python engine. It initializes the connection and retrieves the catalog, including allowed tools’ names, descriptions and schemas. It invokes no business tools. A successful test confirms connection and discovery at that moment; permissions for a later call may differ.

In the Windows application, the test finds Python in the persistent data folder retained across updates. If it has not been prepared yet, Studio sets it up automatically using Prime Agent and uv, so the first test may take longer. No manual setup command is needed.

You can search, edit, enable, disable or remove added servers. Removal requires confirmation and also deletes OAuth credentials for that server alone. Studio retains the Linear and Notion cards, whose names are reserved. These services run through the generic `mcp` module. Custom HTTP and stdio servers remain supported. This panel is not a copy of the terminal’s `/plugins` catalog or its multi-account manager.

New settings apply from the **next message**, in every conversation. A run in progress keeps its own; Studio does not interrupt it to apply a change. To try a newly added connection, ask Prime Agent to use that MCP.

## Connect with OAuth

For an OAuth-compatible HTTP server, choose **Connect**, then **Authorize in the browser**. Studio handles authorization-server discovery, dynamic client registration and secure exchange with PKCE.

- **On the PC**: returning to Studio’s local server is automatic.
- **On a phone**: after authorization, the browser may reach an inaccessible `http://localhost:5370…/callback?…` address. Copy this **complete URL**, return to the MCP manager, paste it into **Full return address** and confirm. Studio verifies that it belongs to the ongoing connection.

You can cancel the connection; it expires after three minutes. Under **Advanced options**, OAuth mode also accepts the native optional identity fields:

- **Client ID** (`oauthClientId`) for a preregistered application.
- **Client secret environment variable** (`oauthClientSecretEnvVar`), the variable name only. A missing or empty value fails before a network request.
- **Client metadata URL** (`oauthClientMetadataUrl`), an HTTPS document URL when supported by the server.
- **Scopes** (`oauthScopes`), one token per line. Leave empty for native scope discovery.

These fields remain unchanged when you edit unrelated options. Clear a field to remove it. Changing the endpoint or identity removes the old grant and requires a new login.

Studio retains the confidential client identity returned by dynamic registration and uses it for both code exchange and token refresh. This avoids the Supabase HTTP 422 error caused by a missing secret. Local HTTPS fixtures validate exchange and refresh, not a real Supabase account login. Reconnect a registration that is still failing. Supabase’s removal from the bundled catalog does not block a custom server URL. **Direct token** remains an option when the service accepts it.

## Configuration and privacy

The manager edits only `mcpServers` in `~/.prime/agent/settings.json`, under Prime Agent’s native file lock. It preserves model defaults and other settings. If another window changes the same server, the write is rejected and the list must be reloaded.

Prime Agent stores OAuth credentials in `~/.prime/agent/auth.json`, under `mcp:server-name`. Model accounts remain separate. OAuth tokens, saved header values and private URL parameters are not returned to the interface. When editing, a `null` header value means **keep the existing value**. Changing the address requires replacing or removing retained private headers; old OAuth credentials for that server are removed.

MCP management is available through authenticated gateways with **full control**. It is unavailable in read-only mode. Tests and OAuth authorization use their own processes; they do not close running agents.
