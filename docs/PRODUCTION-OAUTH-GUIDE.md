# Workorio MCP — Production OAuth 2.1 & Deployment Guide

This guide documents the production authentication architecture, OAuth 2.1 + PKCE flow, security model, Laravel backend requirements, testing workflow, Claude connector setup, and Hostinger deployment assessment for `workorio-mcp`.

---

## 1. Authentication Architecture

```
+----------------+   OAuth 2.1 + PKCE + Bearer    +--------------------+   User Sanctum Token    +------------------+
|  Claude AI /   | <============================> |   workorio-mcp     |   + Session X-Tenant-ID   | Workorio Laravel |
|  MCP Client    |   Opaque MCP Token (never      |  (Node.js + TS)    | ------------------------> |    REST API      |
+----------------+   receives Sanctum creds)      +--------------------+                           +------------------+
                                                            |
                                                            | AES-256-GCM encrypted
                                                            v
                                                  [auth-store.enc.json]
```

- **Laravel is the single source of truth** for identity, passwords, tenant membership, active status (`is_login`), and role authorization (`Role::role_name === 'admin'`).
- **No shared token or demo account**: every admin connects with their own Workorio credentials and receives their own isolated session bound to their personal Sanctum token and authenticated `tenant_id`.
- **Two completely separate token planes**:
  - **Claude <-> MCP**: OAuth 2.1 Authorization Code + PKCE (`S256`) issuing opaque, short-lived `wmcp_at_*` access tokens and rotating `wmcp_rt_*` refresh tokens.
  - **MCP <-> Laravel**: Each session's Sanctum token is encrypted at rest with **AES-256-GCM** using `TOKEN_ENCRYPTION_KEY`, kept inside the server, and sent upstream with that session's fixed `X-Tenant-ID`. It is never returned to Claude or written to logs.

---

## 2. OAuth 2.1 Connection Flow (Claude Compatible)

1. **Discovery**: Claude hits `POST /mcp` unauthenticated -> receives `401 Unauthorized` with `WWW-Authenticate: Bearer resource_metadata="<MCP_PUBLIC_URL>/.well-known/oauth-protected-resource/mcp"`.
2. **Metadata Lookup**:
   - `GET /.well-known/oauth-protected-resource/mcp` (and fallback `/.well-known/oauth-protected-resource`) returns RFC 9728 Protected Resource Metadata.
   - `GET /.well-known/oauth-authorization-server` returns RFC 8414 Authorization Server Metadata (`authorization_endpoint`, `token_endpoint`, `registration_endpoint`, `revocation_endpoint`, `code_challenge_methods_supported: ["S256"]`).
3. **Client Registration**: Claude registers dynamically via `POST /oauth/register` (RFC 7591) with redirect URI `https://claude.ai/api/mcp/auth_callback` (or uses pre-configured `OAUTH_STATIC_CLIENT_ID`). Unlisted redirect URIs are rejected (`400 invalid_redirect_uri`).
4. **Admin Sign-In Screen (`GET /oauth/authorize`)**:
   - Validates `client_id`, exact `redirect_uri`, `response_type=code`, `state`, `code_challenge_method=S256`, `code_challenge`, `scope`, and `resource`.
   - Renders the clean Workorio Administrator Sign-In page (`Login ID`, `Password`, `Sign in`), protected by an HMAC-signed `tx` payload, `HttpOnly`/`SameSite=Lax` CSRF cookie, `X-Frame-Options: DENY`, strict CSP, and `Cache-Control: no-store`.
5. **Credential & Role Verification (`POST /oauth/authorize`)**:
   - Rate-limited per IP and per `login_id` (`429 Too Many Requests` + `Retry-After`).
   - Submits `{ login_id, password }` to Laravel `POST /api/login`.
   - Checks `role_name` returned by Laravel's Role Master relationship (`role_name.trim().toLowerCase() === 'admin'`). No `role_id` or user ID is hardcoded.
   - **If not `admin`** (or missing/`'not found'`): immediately revokes the temporary Sanctum token via `POST /api/logout` and renders HTTP `403`:
     > `"Access denied. Only Workorio administrators can use this connector."`
   - **If `admin`**: stores a short-lived single-use authorization code (`OAUTH_CODE_TTL_SECONDS`, default 300s) containing the AES-256-GCM encrypted Sanctum token, `tenantId`, and `codeChallenge` (never the password), then redirects back to `redirect_uri?code=...&state=...&iss=...`.
6. **PKCE Token Exchange (`POST /oauth/token`)**:
   - Enforces single-use authorization codes (replaying a consumed code immediately revokes any session it issued).
   - Verifies RFC 7636 PKCE `S256` (`base64url(sha256(code_verifier)) === code_challenge`) in constant time.
   - Issues opaque `access_token` (`OAUTH_ACCESS_TOKEN_TTL_SECONDS`, default 900s) and `refresh_token` (`OAUTH_REFRESH_TOKEN_TTL_SECONDS`, default 604800s).
7. **Live Per-Request Admin Enforcement (`ALL /mcp`)**:
   - `requireBearerAuth` validates the MCP Bearer token and calls `WorkorioOAuthTokenVerifier.verifyAccessToken()`.
   - On **every request** (and on `grant_type=refresh_token`), `workorio-mcp` calls Laravel `GET /api/auth/me` with that session's decrypted Sanctum token and authenticated `X-Tenant-ID`.
   - If the token expired (`401`), the user was disabled (`is_login !== 1` / `403`), the role was changed away from `admin`, or the tenant is invalid: the MCP session is immediately deleted, upstream token cleanup is triggered when applicable, and HTTP `401` is returned so Claude stops access and requires re-authentication.
8. **Tool Execution**:
   - `createMcpHandler((ctx) => ...)` instantiates a per-request `WorkorioApiClient` scoped strictly to that session's decrypted Sanctum token and `tenantId`. All 15 existing read-only tools work without modification, and sensitive response keys (`password`, `remember_token`, `face_embeddings`, `fcm_token`, `sanctum_token`, etc.) are stripped defensively.

---

## 3. Required Environment Variables

See [`.env.example`](../.env.example).

| Variable | Required (Prod) | Description |
|---|---|---|
| `NODE_ENV` | Yes (`production`) | Enables strict startup fail-fast validation (HTTPS, secrets, no localhost, no quick tunnels). |
| `HOST` / `PORT` | Recommended | Bind address (e.g. `127.0.0.1` behind reverse proxy) and port (`3000`). |
| `MCP_PUBLIC_URL` | **Yes (`https://...`)** | Public HTTPS URL of the MCP server (used as OAuth `issuer` and `https://.../mcp` resource identifier). |
| `ALLOWED_HOSTS` | Recommended | Comma-separated allowed `Host` header hostnames for DNS-rebinding defense (automatically includes `MCP_PUBLIC_URL` host). |
| `ALLOWED_ORIGINS` | Optional | Extra allowed browser `Origin` hostnames (in addition to `claude.ai`, `claude.com`, and `MCP_PUBLIC_URL` host). |
| `ALLOWED_REDIRECT_URIS` | Optional | Additional exact redirect URIs (default already permits `https://claude.ai/api/mcp/auth_callback` and `https://claude.com/api/mcp/auth_callback`). Must be `https://` in production. |
| `OAUTH_ALLOW_INSECURE_HTTP` | `false` | Local dev/test HTTP issuer opt-in. Startup fails if `true` in production. |
| `ALLOW_CLOUDFLARE_QUICK_TUNNEL` | `false` | Local dev `.trycloudflare.com` opt-in. Startup fails if `true` in production. |
| `WORKORIO_API_BASE_URL` | **Yes** | Base URL of the Workorio Laravel API (e.g., `https://app.yourdomain.com/api`). |
| `WORKORIO_AUTH_SCHEME` | Optional (`Bearer`) | HTTP Authorization scheme sent to Laravel. |
| `WORKORIO_API_TIMEOUT_MS` | Optional (`10000`) | Axios request timeout in milliseconds. |
| `WORKORIO_API_MAX_RETRIES` | Optional (`1`) | Transient `GET` retry count (never retries 401/403/404/422). |
| `OAUTH_SIGNING_SECRET` | **Yes (>= 32 chars)** | HMAC-SHA256 secret used for signed OAuth form transactions and token lookup hashing. |
| `TOKEN_ENCRYPTION_KEY` | **Yes (32-byte key)** | 64-char hex or base64 32-byte key used for AES-256-GCM encryption of Sanctum tokens and persisted store. |
| `AUTH_STORE_PATH` | Recommended | Path to encrypted store file (default `./data/auth-store.enc.json`, mode `0600`). |
| `OAUTH_CODE_TTL_SECONDS` | Optional (`300`) | Authorization code lifetime (seconds). |
| `OAUTH_ACCESS_TOKEN_TTL_SECONDS` | Optional (`900`) | MCP access token lifetime (seconds). |
| `OAUTH_REFRESH_TOKEN_TTL_SECONDS` | Optional (`604800`) | MCP refresh token lifetime (seconds). |
| `OAUTH_STATIC_CLIENT_ID` / `SECRET` | Optional | Optional pre-registered OAuth client credentials alongside Dynamic Client Registration. |
| `LOGIN_RATE_LIMIT_WINDOW_MS` / `MAX_ATTEMPTS` | Optional (`900000` / `10`) | Login brute-force protection window & limit per IP and per `login_id`. |
| `MCP_RATE_LIMIT_WINDOW_MS` / `MAX_REQUESTS` | Optional (`60000` / `120`) | Authenticated `/mcp` and OAuth API rate limit. |

Generate strong production secrets:

```bash
node -e "console.log('OAUTH_SIGNING_SECRET=' + require('crypto').randomBytes(32).toString('hex'))"
node -e "console.log('TOKEN_ENCRYPTION_KEY=' + require('crypto').randomBytes(32).toString('hex'))"
```

---

## 4. Minimal Laravel Backend Requirements

Only the minimum safe changes were added to the existing Workorio Laravel backend (zero existing business logic altered):

1. `routes/api.php`:
   - Added `'tenant.db'` before `'auth:sanctum'` on `GET /api/user` so multi-tenant Sanctum tokens resolve properly in `get_my_account`.
   - Added inside `Route::middleware(['tenant.db', 'auth:sanctum'])`:
     - `GET /api/auth/me` -> `AuthController@me`
     - `POST /api/logout` -> `AuthController@logout`
2. `app/Http/Controllers/Api/AuthController.php`:
   - `me(Request $request)`: validates `X-Tenant-ID` against master `Tenant` table, eager-loads `role`, denies disabled accounts (`is_login != 1`) with `403`, and returns `{ id, name, email, username, role_id, role_name, is_login, is_manager, tenant_id }`.
   - `logout(Request $request)`: deletes `$request->user()?->currentAccessToken()`.

---

## 5. How an Admin Connects Workorio in Claude

1. Ensure `workorio-mcp` is deployed over **HTTPS** at a public domain (e.g., `https://mcp.yourdomain.com`).
2. In Claude -> **Settings -> Connectors -> Add custom connector**:
   - Name: `Workorio`
   - Remote MCP Server URL: `https://mcp.yourdomain.com/mcp`
   - Leave OAuth Client ID / Client Secret blank (Claude discovers `/.well-known/oauth-protected-resource/mcp` and registers via `/oauth/register` automatically), **or** enter `OAUTH_STATIC_CLIENT_ID` / `OAUTH_STATIC_CLIENT_SECRET` if configured.
3. Click **Connect**.
4. Claude opens the **Workorio MCP Connector — Administrator Sign In** page.
5. Enter your normal Workorio **Login ID** (email or username) and **Password**, then click **Sign in**.
6. Only accounts with the `admin` role in Laravel Role Master are authorized; non-admins receive `"Access denied. Only Workorio administrators can use this connector."`.
7. Once redirected back to Claude, all 15 read-only Workorio tools are available.

---

## 6. How to Disconnect / Revoke Access

- **From Claude:** Open **Settings -> Connectors -> Workorio -> Disconnect** (Claude calls `POST /oauth/revoke` when supported and drops local tokens).
- **Server / Admin Side:**
  - Call `POST https://mcp.yourdomain.com/oauth/revoke` with `token=<access_or_refresh_token>` to delete the MCP session and revoke the underlying Laravel Sanctum token via `POST /api/logout`.
  - Disable the user's Workorio login (`is_login = 0`), change their role away from `admin`, or delete their Sanctum tokens in Workorio Laravel: access stops immediately on the very next MCP request or token refresh.

---

## 7. Local Testing Instructions

```bash
# 1. Typecheck, compile, and run full test suite (all 12+ security, OAuth, and tool scenarios)
npm run typecheck
npm run build
npm test

# 2. Run local Laravel backend (in workorio folder)
php artisan serve --host=127.0.0.1 --port=8000

# 3. Start Workorio MCP server in local development mode (in MCP folder)
npm run dev
```

Verify local health & OAuth metadata:
- `GET http://127.0.0.1:3000/health`
- `GET http://127.0.0.1:3000/.well-known/oauth-protected-resource/mcp`
- `GET http://127.0.0.1:3000/.well-known/oauth-authorization-server`

---

## 8. Hostinger Shared Hosting Assessment & Production Recommendations

### Assessment of Current Environment (Hostinger Shared Hosting, No Domain/Subdomain Yet)

Hostinger's standard **Shared / Web Hosting (hPanel Node.js)** environment has concrete operational constraints that make it **unsuitable for reliable production operation** of a stateful OAuth-protected Streamable HTTP MCP server:

1. **No Domain / No HTTPS Endpoint (Hard Blocker):**
   - Claude Remote MCP Custom Connectors require a **public `https://` URL with a valid TLS certificate** (and OAuth 2.1 requires HTTPS `issuer` / `authorization_endpoint` / `token_endpoint` / `redirect_uri`).
   - Cloudflare Quick Tunnels (`*.trycloudflare.com`) are ephemeral development URLs whose hostnames rotate on every restart and cannot be used for production OAuth clients or stable Claude connectors.
2. **HTTP Request Timeouts & Proxy Buffering:**
   - Hostinger Shared Hosting imposes a **120-second request execution limit** and **blocks inbound WebSockets**; SSE (`GET /mcp`) or long-running Streamable HTTP streams are terminated by proxy limits.
3. **Process Lifecycle & Restart Recycling (Shared Disk / Multi-Worker Limits):**
   - Shared hosting recycles idle Node.js passenger/app workers aggressively and offers limited memory/process guarantees. While `EncryptedAuthStore` persists OAuth clients, codes, and sessions cleanly to disk (`AUTH_STORE_PATH`) for single-process restarts, multi-worker/ephemeral container restarts without guaranteed persistent local storage would break active OAuth tokens and reset in-memory rate-limit counters.
4. **Upstream Network / Same-Origin Isolation:**
   - `workorio-mcp` must reach `WORKORIO_API_BASE_URL` cleanly with low latency (per-request `/api/auth/me` verification + tool query). If Laravel is hosted separately or behind shared-hosting firewalls, outbound latency adds to every MCP tool call.

### Smallest Practical Hosting Change Recommended

1. **Point a subdomain or domain** (for example `mcp.<your-workorio-domain>.com`) with TLS/HTTPS enabled (Let's Encrypt or Cloudflare Full Strict SSL).
2. **Deploy `workorio-mcp` on one of these minimal production setups:**
   - **Option A (Recommended on Hostinger):** **Hostinger KVM VPS** (smallest tier, e.g. KVM 1) running:
     - Node.js 20 LTS (`npm ci --omit=dev && npm run build && NODE_ENV=production node dist/index.js`) managed by **PM2** (`instances: 1`, persistent local disk for `./data/auth-store.enc.json` chmod `0600`), behind **Nginx** (or Caddy) terminating HTTPS TLS cleanly without the 120s shared-hosting cutoff.
   - **Option B (Managed PaaS):** **Render / Railway / Fly.io** Node service with a built-in `*.onrender.com` / `*.up.railway.app` HTTPS URL + a small mounted persistent volume for `AUTH_STORE_PATH`.
   - *(Note: If you later scale beyond 1 Node instance behind a load balancer, replace `EncryptedAuthStore` with a shared Redis or encrypted database-backed store so sessions and rate-limit buckets are shared across instances.)*

---

## 9. Security Checklist

- Plaintext Workorio passwords are never logged or persisted.
- Sanctum tokens are AES-256-GCM encrypted at rest and never exposed in OAuth responses, `/health`, logs, or tool outputs.
- Authorization codes and tokens are generated via `node:crypto.randomBytes`, hashed with HMAC-SHA256 at lookup, single-use protected against replay, and PKCE `S256`-enforced.
- Every `/mcp` request re-validates live admin status and active account flag against Laravel (`GET /api/auth/me`) using the caller's own session token and locked `tenant_id`.
- `Host` and `Origin` header validation blocks DNS rebinding; login and MCP rate limiting defend against brute force.
- All 15 MCP tools are strictly read-only (`readOnlyHint: true`, zero write operations).
