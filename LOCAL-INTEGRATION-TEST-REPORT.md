# Workorio MCP — Local Integration Test Report

**Date:** 2026-12-17  
**Workspace:** `d:\TRIserv\workorio backend\MCP`  
**Upstream Backend Tested:** Live local Workorio Laravel API (`http://127.0.0.1:8000/api`) + local MariaDB multi-tenant databases (Tenant 1 `triserv`, Tenant 2 `xyz`)  
**Tunnel Tested:** Temporary Cloudflare Quick Tunnel (`cloudflared` v2026.12.1 -> `https://perl-subsidiaries-pdf-tapes.trycloudflare.com`, terminated after testing)

> **Scope & Honesty Note:** End-to-end OAuth 2.1 + PKCE + Dynamic Client Registration (`redirect_uri: https://claude.ai/api/mcp/auth_callback`) and Streamable HTTP MCP calls were executed live **through a real Cloudflare Quick Tunnel** against the real running Laravel backend and MariaDB using a temporary Claude-compatible protocol client and temporary local DB test accounts (cleaned up immediately after testing; no plaintext user passwords or tokens were altered or logged). Connecting from Anthropic's hosted `claude.ai` web UI itself requires an interactive user login in Claude's browser UI and was not automated from the CLI.

---

## 1. Executive Summary

| # | Requirement Tested | Result | Notes |
|---|---|---|---|
| 1 | Keep Laravel & MCP implementation unchanged unless a bug is found | **PASS** | Neither Laravel application code nor MCP TypeScript application code required changes during verification. |
| 2 | Laravel + MCP + Cloudflare Quick Tunnel end-to-end | **PASS (with operational note)** | Default QUIC mode hit Cloudflare `530 / Error 1033`; `--protocol http2` connected reliably (`del06`, `http2`). Both `ALLOW_CLOUDFLARE_QUICK_TUNNEL=true` and `MCP_PUBLIC_URL=<tunnel-url>` must be set when running Quick Tunnel. |
| 3 | OAuth 2.1 + PKCE admin login against live Laravel | **PASS** | Full flow (`/.well-known/*` -> `/oauth/register` -> `GET/POST /oauth/authorize` -> `/oauth/token` PKCE `S256`) issued `Bearer` `access_token` (`expires_in: 900`, `scope: workorio:read`) without exposing Sanctum tokens. |
| 4 | Non-admin user login denied | **PASS** | Non-admin role (`Sales`, `role_id=4`) returned HTTP `403` with exact message `"Access denied. Only Workorio administrators can use this connector."` and `0` orphan Sanctum tokens remained in MariaDB. |
| 5 | All 15 existing read-only MCP tools tested live | **PASS (15/15)** | Every registered read-only tool succeeded (`200`, `isError: false`, `hasSensitiveLeak: false`) through the Quick Tunnel against live Laravel data. |
| 6 | MCP server restart & encrypted store persistence | **PASS** | After `SIGTERM` kill and fresh `node dist/index.js` startup reading the same `auth-store.enc.json`, both the pre-restart `access_token` (`200`) and `refresh_token` rotation (`200`) succeeded. |
| 7 | Multiple admin sessions & concurrent requests | **PASS** | Concurrent parallel requests (`Promise.all`) from Tenant 1 Admin and Tenant 2 Admin returned isolated Tenant 1 and Tenant 2 accounts (`200`) and employee lists (`200`) with zero cross-contamination. |
| 8 | Role demotion immediately blocks access | **PASS** | Changing Tenant 1 Admin's `role_id` in MariaDB to `Sales` immediately caused the next `/mcp` request to return HTTP `401` and wiped the session, while Tenant 2 Admin remained `200`. |
| 9 | Laravel downtime & network failure safety | **PASS** | Unreachable Laravel (`http://127.0.0.1:59999/api`) yielded HTTP `503` safe message on login and HTTP `500` (`server_error`) on `/mcp` without leaking secrets or prematurely deleting the valid session; returning Laravel online immediately restored `/mcp` (`200`). |
| 10 | No passwords, Sanctum tokens, or OAuth secrets in logs | **PASS** | Inspected 110 Pino debug/info/warn log lines from the live run: `0` leaked passwords, access/refresh tokens, auth codes, or signing/encryption secrets; all security audit events (`auth.login_success`, `auth.login_denied_non_admin`, `mcp.tool_access`, `auth.request_rejected_revoked`) were present. |

---

## 2. Detailed Test Evidence

### A. Cloudflare Quick Tunnel, Discovery Metadata & OAuth Security Challenge

- **Tunnel Endpoint:** `https://perl-subsidiaries-pdf-tapes.trycloudflare.com` -> `http://127.0.0.1:3099`
- **Health Checks:**
  - `GET http://127.0.0.1:3099/health` -> `200 OK` (`authMode: "oauth2.1-pkce"`, `readOnlyMode: true`, `workorioConfigured: true`, `pendingToolsCount: 2`)
  - `GET https://perl-subsidiaries-pdf-tapes.trycloudflare.com/health` -> `200 OK`
- **Metadata Endpoints (RFC 9728 / RFC 8414):**
  - `GET /.well-known/oauth-protected-resource/mcp` -> `200 OK`, `resource: "https://perl-subsidiaries-pdf-tapes.trycloudflare.com/mcp"`, `scopes_supported: ["workorio:read"]`
  - `GET /.well-known/oauth-authorization-server` -> `200 OK`, `code_challenge_methods_supported: ["S256"]`, `grant_types_supported: ["authorization_code", "refresh_token"]`
- **Unauthenticated `POST /mcp`:**
  - Status: `401 Unauthorized`
  - Header: `WWW-Authenticate: Bearer error="invalid_token", error_description="Missing Authorization header", scope="workorio:read", resource_metadata="https://perl-subsidiaries-pdf-tapes.trycloudflare.com/.well-known/oauth-protected-resource/mcp"`
- **Dynamic Client Registration (`POST /oauth/register`):**
  - Status: `201 Created`, callback `https://claude.ai/api/mcp/auth_callback`, `token_endpoint_auth_method: "none"`

### B. Admin vs Non-Admin Authorization

- **Non-Admin (`Sales` role in Tenant 1):**
  - `POST /oauth/authorize` -> HTTP `403`
  - Rendered HTML error banner verified: `"Access denied. Only Workorio administrators can use this connector."`
  - MariaDB `personal_access_tokens` count for that user immediately after denial: `0` (MCP revoked the temporary Laravel login token via `POST /api/logout`).
- **Admin (`admin` role in Tenant 1):**
  - `GET /oauth/authorize` -> HTTP `200` (Login form + `HttpOnly; SameSite=Lax; Secure` CSRF cookie + signed `tx`)
  - `POST /oauth/authorize` -> HTTP `302` redirect to `https://claude.ai/api/mcp/auth_callback` with single-use `code` and matching `state`
  - `POST /oauth/token` (`grant_type=authorization_code` + PKCE `S256` `code_verifier`) -> HTTP `200` (`expires_in: 900`, `scope: "workorio:read"`)

### C. Live Results for All 15 Existing Read-Only MCP Tools (Over Cloudflare Quick Tunnel)

| # | Tool Name | HTTP Status | `isError` | Payload Size (chars) | Sensitive Fields Stripped | Observed Live Output Summary |
|---|---|---|---|---|---|---|
| 1 | `get_connector_status` | `200` | `false` | `785` | Yes | Confirmed `readOnlyMode: true`, scoped `workorioApi.configured: true`, `pendingToolsCount: 2`. |
| 2 | `get_my_account` | `200` | `false` | `1909` | Yes | Returned authenticated Tenant 1 admin (`id: 34`, `roleId: 1`) + navigation `menus`. |
| 3 | `search_leads` | `200` | `false` | `8036` | Yes | Returned live paginated leads (`total: 4690`, sample `id: 5695`). |
| 4 | `get_lead_details` | `200` | `false` | `3865` | Yes | Returned full CRM details for lead `id: 5695` (`AV Goel Plastic Industry Pvt. Ltd.`). |
| 5 | `get_my_assigned_leads` | `200` | `false` | `878` | Yes | Returned live assigned-to-me paginator (`total: 0` for fresh test user) + summary stats. |
| 6 | `search_employees` | `200` | `false` | `16458` | Yes (`face_embeddings` removed) | Returned employee directory (`total: 22`, `active: 10`, `inactive: 12`). |
| 7 | `get_attendance_summary` | `200` | `false` | `1812` | Yes | Returned month `2026-12` today status and attendance summary. |
| 8 | `get_attendance_records` | `200` | `false` | `27983` | Yes | Returned daily `2026-12` attendance records (`per_page: 5`). |
| 9 | `search_calling_records` | `200` | `false` | `133` | Yes | Returned calling records paginator (`scope: my`, `total: 0`). |
| 10 | `get_calling_summary` | `200` | `false` | `9813` | Yes | Returned live campaign/list counts (`totalCampaigns: 13`, `totalCallingLists: 12`). |
| 11 | `get_calling_campaigns` | `200` | `false` | `1718` | Yes | Returned live campaigns (`id: 13 "Xyz"`, `id: 12 "Workorio Call 2001-2501"`, ...). |
| 12 | `get_calling_remarks_and_attempts` | `200` | `false` | `576` | Yes | Returned calling contact `id: 1` (`Aman`) with remarks/attempts payload. |
| 13 | `get_sales_summary` | `200` | `false` | `885` | Yes | Returned live sales pipeline and summary statistics. |
| 14 | `get_subscriptions` | `200` | `false` | `122` | Yes | Returned live subscriptions paginator (`total: 0`). |
| 15 | `search_prospects` | `200` | `false` | `1749` | Yes | Returned live prospects paginator (`total: 5598`). |

### D. Persistence, Concurrency, Role Demotion, Downtime & Log Audit

- **Server Restart Persistence:** Killing `dist/index.js` (`SIGTERM`) and restarting against the same AES-256-GCM `auth-store.enc.json` preserved client registrations, sessions, and refresh tokens: `get_my_account` (`200`) and `POST /oauth/token` refresh rotation (`200`, new `access_token`) both passed immediately after restart.
- **Concurrent Multi-Admin & Multi-Tenant Isolation:** Parallel `Promise.all` calls across Tenant 1 Admin (`mcp_e2e_admin_t1@workorio.local`) and Tenant 2 Admin (`mcp_e2e_admin_t2@workorio.local`) returned `200` with each admin's exact tenant identity and isolated employee list.
- **Immediate Role Demotion Enforcement:** Demoting Tenant 1 Admin in MariaDB (`role_id` updated from `admin` to `Sales`) caused the very next `POST /mcp` call to return `401` and revoked that session, while Tenant 2 Admin continued working (`200`).
- **Laravel Downtime & Recovery:** With Laravel unreachable (`http://127.0.0.1:59999/api`):
  - `POST /oauth/authorize` returned HTTP `503` with safe message `"Authentication service is temporarily unavailable. Please try again."`
  - Existing authenticated `POST /mcp` returned HTTP `500` (`{"error":"server_error","error_description":"Unable to verify Workorio authorization status."}`) without destroying the valid session; once Laravel came back online, the same token immediately resumed working (`200`).
- **Log Redaction Audit:** Across `110` Pino JSON log lines (`LOG_LEVEL=debug`), `0` passwords, `0` OAuth codes/access/refresh tokens, and `0` signing/encryption secrets appeared.

### E. Automated Unit & Integration Suite (`npm test`)

- `npm run typecheck` (`tsc --noEmit`): **Passed (0 errors)**
- `npm run build` (`tsc`): **Passed**
- `npm test` (`vitest run`): **4/4 test files passed, 16/16 tests passed** (`workorio-api.test.ts`, `mcp-server.test.ts`, `tools.test.ts`, `auth.test.ts`)

---

## 3. Issues / Failures Encountered & Fixes / Workarounds Applied

1. **Cloudflare Quick Tunnel HTTP `530` / Error `1033` with default QUIC transport:**
   - **Observed failure:** Running `cloudflared tunnel --url http://127.0.0.1:3099` without protocol flags timed out registering the tunnel edge connection cleanly, producing Cloudflare `530` (`Error 1033`).
   - **Fix / Workaround:** Running `cloudflared tunnel --protocol http2 --url http://127.0.0.1:3099` completed edge registration (`connIndex=0`, `protocol=http2`) reliably.
2. **Newly created Quick Tunnel DNS propagation lag (`ENOTFOUND` negative caching):**
   - **Observed failure:** Polling `https://<slug>.trycloudflare.com/health` immediately at `t=0` caused Windows OS DNS to cache a negative `NXDOMAIN` response (`getaddrinfo ENOTFOUND`) for tens of seconds.
   - **Workaround for local testing:** Wait ~10–15 seconds (or verify `Resolve-DnsName <tunnel-host> -Server 1.1.1.1` succeeds) before opening the tunnel URL in a browser or connecting Claude.
3. **Local `.env` configuration synchronization for Quick Tunnel testing:**
   - The workspace `.env` defaults to `MCP_PUBLIC_URL=http://127.0.0.1:3000` and `ALLOW_CLOUDFLARE_QUICK_TUNNEL=false` for local localhost development.
   - Whenever testing locally via Cloudflare Quick Tunnel with Claude, you must:
     1. Start `cloudflared tunnel --protocol http2 --url http://127.0.0.1:3000` first to obtain the temporary `https://<slug>.trycloudflare.com` URL.
     2. Temporarily set `MCP_PUBLIC_URL=https://<slug>.trycloudflare.com`, `ALLOW_CLOUDFLARE_QUICK_TUNNEL=true`, and `OAUTH_ALLOW_INSECURE_HTTP=false` in `.env`.
     3. Start `npm run dev` (or `npm run build && npm start`) so OAuth discovery metadata (`resource`, `issuer`, `authorization_endpoint`, `token_endpoint`) advertises the live HTTPS tunnel URL.
4. **No bugs found in MCP or Laravel application code:**
   - Neither `d:\TRIserv\workorio backend\workorio` nor `d:\TRIserv\workorio backend\MCP` source code required fixes during this test run.

---

## 4. Remaining Production Requirements

Before deploying permanently for team/production use outside local development:

1. **Custom Domain + Valid HTTPS/TLS:** Acquire a domain or subdomain (e.g., `https://mcp.yourdomain.com`) with Let's Encrypt or Cloudflare Full Strict TLS. Quick Tunnels (`*.trycloudflare.com`) rotate URLs on every restart and are strictly for temporary local testing.
2. **Production Host (Hostinger KVM VPS or Managed Node PaaS):** Hostinger Shared Hosting enforces 120s HTTP request limits, blocks WebSockets, and recycles workers/ephemeral storage. Deploy `node dist/index.js` as a persistent single process on Hostinger KVM VPS (Nginx + TLS + PM2) or a managed PaaS with persistent disk (or replace `EncryptedAuthStore` with Redis if horizontally scaling multiple instances).
3. **Production Environment Flags:** Set `NODE_ENV=production`, `MCP_PUBLIC_URL=https://mcp.<your-domain>`, `WORKORIO_API_BASE_URL=https://<your-workorio-domain>/api`, `ALLOW_CLOUDFLARE_QUICK_TUNNEL=false`, `OAUTH_ALLOW_INSECURE_HTTP=false`, strong 32+ char `OAUTH_SIGNING_SECRET`, and 32-byte `TOKEN_ENCRYPTION_KEY`.
4. **Interactive `claude.ai` UI Verification:** Once you start your local Quick Tunnel (or deploy to your HTTPS domain), complete one interactive click-through in **Claude -> Settings -> Connectors -> Add custom connector** with your real admin account to verify browser UX end-to-end.
5. **Two Pending Calling Tools:** `get_campaign_details` and `get_calling_performance` remain pending until corresponding Workorio Laravel API endpoints are created.
