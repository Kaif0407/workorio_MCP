# Workorio API Endpoint Inventory & MCP Mapping

Source verified against [api.php](../api.php) and live local Workorio REST API probes (`http://127.0.0.1:8000/api`).

> **Security Note:** Never store passwords, Sanctum tokens, or OAuth secrets (`OAUTH_SIGNING_SECRET`, `TOKEN_ENCRYPTION_KEY`) in this document.

---

## Authentication & Multi-Tenancy Overview

Workorio uses a **two-part server-side authentication model** on API routes, paired with **OAuth 2.1 + PKCE (`S256`)** between Claude and `workorio-mcp`:

1. **Admin Login (`POST /api/login`)**
   - Body: `{ "login_id": "<email_or_username>", "password": "<password>" }` (also accepts `"email"` for backward compatibility).
   - Searches tenant databases, verifies `is_login`, and issues a **Laravel Sanctum** plain-text Bearer token along with `tenant_id`, `role_name` (from the `Role` relationship), `permissions`, `feature_flags`, and `menus`.
   - `workorio-mcp` requires `role_name === 'admin'` (resolved from Role Master, never hardcoded IDs), encrypts each admin's Sanctum token with AES-256-GCM bound to their `tenant_id`, and returns an opaque OAuth 2.1 MCP access token to Claude.
2. **Per-Request Live Verification (`GET /api/auth/me`) & Revocation (`POST /api/logout`)**
   - Every authenticated `/mcp` request verifies the OAuth Bearer token against `workorio-mcp`'s encrypted session store AND calls `GET /api/auth/me` with that admin's own Sanctum token and `X-Tenant-ID` to confirm `is_login === 1`, `role_name === 'admin'`, and valid tenant status.
   - `POST /api/logout` revokes the Sanctum `currentAccessToken()` on disconnect/revocation (`POST /oauth/revoke`) or non-admin denial.
3. **Authenticated Tool Requests (`tenant.db` + `auth:sanctum`)**
   - `bootstrap/app.php` prepends `SetTenantDatabase` middleware to all `/api/*` routes.
   - Required request headers on every upstream Workorio call (injected per session internally by `workorio-mcp`):
     - `Authorization: Bearer <decrypted_user_sanctum_token>`
     - `X-Tenant-ID: <authenticated_user_tenant_id>`
     - `Accept: application/json`
   - Neither Sanctum tokens nor `X-Tenant-ID` are ever exposed to Claude or accepted as tool/request overrides.

---

## Module 1: Authentication

| Method | Endpoint | Auth | Notes | MCP Mapping |
|---|---|---|---|---|
| `POST` | `/api/login` | Public | Returns user profile, `role_name`, `tenant_id`, Sanctum `token`, `permissions`, `feature_flags`, `menus` | OAuth `/oauth/authorize` admin sign-in (never exposed as an AI tool) |
| `GET` | `/api/auth/me` | `tenant.db`, `auth:sanctum` | Verifies active tenant, `is_login === 1`, and returns `role_name` via Role Master | Per-request & refresh admin authorization check |
| `POST` | `/api/logout` | `tenant.db`, `auth:sanctum` | Revokes the caller's `currentAccessToken()` | Session revocation (`POST /oauth/revoke`) & non-admin token cleanup |
| `POST` | `/api/kiosk/login` | Public | Kiosk device authentication | Out of scope |
| `GET` | `/api/app-version` | Public | Returns `{ required_version }` | Out of scope |

---

## Module 2: Account

| Method | Endpoint | Auth | Verified Response Shape | MCP Tool |
|---|---|---|---|---|
| `GET` | `/api/user` | `tenant.db`, `auth:sanctum` | `{ id, employee_id, role_id, is_worklog, is_manager, name, email, username, is_sales, is_task, is_attendance, ... }` | `get_my_account` |
| `GET` | `/api/menus` | `tenant.db`, `auth:sanctum` | `{ success: true, data: [ { key, title, icon, sections } ] }` | `get_my_account` |

---

## Module 3: Leads (CRM / `SalesRecord`)

| Method | Endpoint | Query / Body Params | Verified Response Shape | MCP Tool |
|---|---|---|---|---|
| `GET` | `/api/leads/my-leads` | `search`, `status_id`, `filter_type`, `state_id`, `city_id`, `business_type_id`, `lead_source_id`, `products_id`, `date_from`, `date_to`, `page`, `per_page` | Laravel paginator `{ current_page, data: [...], total, ... }` | `search_leads` (`scope='my'`), `get_my_assigned_leads` (`direction='assigned_to_me'`) |
| `GET` | `/api/leads/all-leads` | Same filters (`user_id` omitted in MCP to prevent impersonation) | Laravel paginator `{ current_page, data: [...], total, ... }` | `search_leads` (`scope='all'`) |
| `GET` | `/api/leads/assigned-leads` | Same filters (leads assigned out by current user) | Laravel paginator `{ current_page, data: [...], total, ... }` | `get_my_assigned_leads` (`direction='assigned_by_me'`) |
| `GET` | `/api/leads/{id}` | Path param `id` | `{ success: true, data: { id, leads_name, contact_person, contact_number, email, remarks, status, product, ... } }` | `get_lead_details` |
| `GET` | `/api/leads/stats` | None | `{ success: true, data: { today_followups, under_process, today_completed, today_pending, today_new } }` | `get_my_assigned_leads`, `get_sales_summary` |
| `GET` | `/api/leads/status-counts` | None | `{ success: true, data: [ { id, status_name, count } ] }` | `get_my_assigned_leads`, `get_sales_summary` |
| `GET` | `/api/leads/filter-options` | None | `{ statuses, states, cities, business_types, lead_sources, products, users }` | `get_lead_filter_options` (read-only) |
| `GET` | `/api/leads/team-leads` | Same filters | Paginated team leads | Future read-only expansion |
| `GET` | `/api/leads/followup-leads` | Same filters | Paginated followup leads | Future read-only expansion |
| `GET` | `/api/leads/all-stats`, `assigned-stats`, `team-stats`, `*-status-counts` | None | Summary stats / status breakdowns | Future read-only expansion |
| `GET` | `/api/leads/cities/{stateId}`, `/api/leads/team-members` | Path `stateId` | Reference lists | Reference helpers |
| `POST` | `/api/leads/add`, `/api/leads/assign` | Write payload | Mutating endpoints | Excluded (read-only mode) |
| `GET/POST` | `/api/indiamart/*`, `/api/leadgen/*`, `/api/remarks`, `/api/business-cards` | Various | External IndiaMART, LeadGen, remarks, business cards | Excluded / future phase |

---

## Module 4: Employees

| Method | Endpoint | Query Params | Verified Response Shape | MCP Tool |
|---|---|---|---|---|
| `GET` | `/api/employees` | `search`, `status` | `{ success: true, stats: { total, active, inactive }, data: [...] }` | `search_employees` *(redacts `face_embeddings`)* |
| `GET` | `/api/employees/birthdays` | None | `{ success: true, count, data: [ { name, dob, image } ] }` | Available helper / future tool |
| `GET` | `/api/employees/form-options`, `/api/employees/city-options` | Optional `state_id` | Reference dropdown options | Reference helpers |
| `GET` | `/api/users` | None | Tenant users list | Reference helper |
| `POST/PUT/DELETE` | `/api/employees`, `/api/employees/{id}`, `/api/employee/location`, `/api/kiosk/*` | Write / tracking | Mutating or location/biometric endpoints | Excluded (read-only mode) |
| **Missing** | `GET /api/employees/{id}` | — | Not defined in `api.php` | `get_employee_details` **pending** (not invented) |

---

## Module 5: Attendance

| Method | Endpoint | Query Params | Verified Response Shape | MCP Tool |
|---|---|---|---|---|
| `GET` | `/api/attendance/today-status` | None | `{ attendance, working_hours, completed_hours, last_action_time, movements, status, cycles, worklog_validation, is_tracking }` | `get_attendance_summary` (`scope='my'`) |
| `GET` | `/api/attendance/history` | `month` (`1..12`), `year`, `per_page` | `{ data: [...], summary: { total_working_days, days_worked, days_absent, attendance_percentage, total_hours, ... }, current_page, last_page, total }` | `get_attendance_records`, `get_attendance_summary` (`scope='my'`) |
| `GET` | `/api/attendance/report/monthly` | `month` (`YYYY-MM`), `branch_id`, `department_id`, `status` | `{ success: true, data: { month, data: [ { user, daily_statuses, summary } ] } }` | `get_attendance_summary` (`scope='organization_monthly'`) |
| `GET` | `/api/attendance/report/date-wise` | `date` (`YYYY-MM-DD`), `branch_id`, `department_id`, `status` | `{ success: true, data: { date, summary, data: [...] } }` | `get_attendance_summary` (`scope='organization_daily'`) |
| `GET` | `/api/attendance/report/users` | None | Users with attendance | Reference helper |
| `GET` | `/api/attendance/report/user-wise` | `user_id`, `month` | Per-employee report | **Excluded from AI input** to prevent arbitrary employee selection |
| `GET` | `/api/attendance/check-validation`, `/api/attendance/unlock-logs` | None | Validation / unlock logs | Excluded |
| `POST` | `/api/attendance/punch-in`, `punch-out`, `break/*`, `unlock-*` | Write payload | Mutating endpoints | Excluded (read-only mode) |

---

## Module 6: Telecalling

| Method | Endpoint | Query Params | Verified Response Shape | MCP Tool |
|---|---|---|---|---|
| `GET` | `/api/calling/all` | `search`, `state_name`, `city_name`, `calling_type_id`, `page`, `per_page` | Laravel paginator `{ current_page, data: [...], total, ... }` | `search_calling_records` (`scope='all'`) |
| `GET` | `/api/calling/my-calls` | `search`, `campaign_id`, `state_name`, `city_name`, `calling_type_id`, `page`, `per_page` | Laravel paginator `{ current_page, data: [...], total, ... }` | `search_calling_records` (`scope='my'`), `get_calling_summary` |
| `GET` | `/api/calling/todays-calls` | Same as `my-calls` | Laravel paginator | `search_calling_records` (`scope='todays'`), `get_calling_summary` |
| `GET` | `/api/calling/converted-calls` | `search`, `campaign_id`, `state_name`, `city_name`, `page`, `per_page` | Laravel paginator | `search_calling_records` (`scope='converted'`), `get_calling_summary` |
| `GET` | `/api/calling/campaign-filters` | None | `{ campaigns: [{id, name}], lists: [{id, name}], states, cities }` | `get_calling_campaigns`, `get_calling_summary` |
| `GET` | `/api/calling/master` | `campaign_id`, `list_id`, `name`, `state_id`, `city_id`, `page`, `per_page` | Laravel paginator of master calling pool | `get_calling_campaigns` (when `campaign_id` supplied) |
| `GET` | `/api/calling/{id}/remarks` | `campaign_id` | `{ lead: {...}, remarks: [{ id, date, remark, user }] }` | `get_calling_remarks_and_attempts` |
| `GET` | `/api/calling/attempts` | `calling_id`, `calling_campaign_id`, `limit`, `page` *(never pass `user_id` from AI)* | `{ success: true, data: { current_page, data: [...], total } }` | `get_calling_remarks_and_attempts`, `get_calling_summary` |
| `GET` | `/api/calling/filter-options`, `my-filters`, `todays-filters`, `junk-calls`, `team-calls`, `assigned-calls`, `lists`, `remarks/meta` | Various | Filter dropdowns / additional queues | Future read-only expansion |
| `POST/DELETE` | `/api/calling/{id}/remarks`, `campaigns`, `lock-leads`, `lists`, `junk/*`, `*/reassign`, `attempts/start|event|complete|sync` | Write payload | Mutating endpoints | Excluded (read-only mode) |
| **Missing** | `/api/calling/performance` | — | Not defined in `api.php` | `get_calling_performance` **pending** (not invented) |

---

## Module 7: Sales and ERP

`api.php` does not have a `/api/sales/*` prefix; CRM sales records (`SalesRecord`) live under `/api/leads/*`, while recurring subscriptions, prospects, projects, tasks, worklogs, leave, petty cash, and calendar live under their own prefixes:

| Sub-Module | Method & Endpoint | Verified Response Shape | MCP Tool / Status |
|---|---|---|---|
| **Sales & Subscriptions** | `GET /api/leads/stats`, `GET /api/leads/status-counts`, `GET /api/subscriptions/stats` | `{ today_followups, ... }`, `status_counts`, `{ total_customers, total_subscriptions, coming_due, overdue }` | `get_sales_summary` |
| **Subscriptions** | `GET /api/subscriptions` (`search`, `status`, `product_id`, `is_active`, `view_group`, `page`, `per_page`) | Laravel paginator | `get_subscriptions` |
| **Prospects** | `GET /api/prospects` (`search`, `page`, `per_page`) | Laravel paginator | `search_prospects` |
| **Projects** | `GET /api/projects/fetch`, `GET /api/project-tracking/{id}`, `GET /api/projects/{id}/worklogs` | Paginated projects / details | Future ERP expansion |
| **Tasks** | `GET /api/tasks/assigned`, `GET /api/tasks/created`, `GET /api/tasks/{id}`, `GET /api/tasks/immediate` | `{ success, tasks }` | Future ERP expansion |
| **Worklogs** | `GET /api/worklog/history`, `GET /api/worklog/report/*` | Paginated worklogs & reports | Future ERP expansion |
| **Leave** | `GET /api/leave`, `GET /api/leave/types`, `GET /api/leave/approvals` | `{ success, data }` | Future ERP expansion |
| **Petty Cash** | `GET /api/petty-cash`, `GET /api/petty-cash/stats` | Paginated petty cash | Future ERP expansion |
| **Calendar & Holidays** | `GET /api/calendar/events`, `GET /api/holidays/upcoming` | Events & holidays | Future ERP expansion |
| **Reports** | `GET /api/payroll/report`, `GET /api/tracking/report/*`, `GET /api/whatsapp-campaigns/report` | Report JSON | Future ERP expansion |
| **Webhooks / Gemini** | `POST /api/msg91/webhook/*`, `indiamart/webhook/*`, `POST /api/gemini/parse-card` | External webhooks / scanner | Excluded |
| **Missing** | `/api/sales/summary`, `/api/sales/records` | Not defined in `api.php` | Covered via `get_sales_summary` (`/leads/stats` + `/subscriptions/stats`) and `search_leads` / `get_subscriptions` / `search_prospects` |
