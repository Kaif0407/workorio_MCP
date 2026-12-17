# Workorio MCP Server — Tools Reference Guide

Generated strictly from the registered MCP tool definitions and Zod input schemas under `src/tools/`, together with observed Laravel route/controller behavior in [api.php](../api.php).

> **Note:** All 15 registered tools are **read-only** (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`). No write/mutation tools are registered. Never pass or expose OAuth tokens, Sanctum tokens, tenant overrides, or passwords in prompts, logs, or tool arguments. See [PRODUCTION-OAUTH-GUIDE.md](PRODUCTION-OAUTH-GUIDE.md) for authentication details.

---

## Quick Classification Index

### 1. Tools That Can Be Called With No Arguments (`{}`)
Every parameter on these **13 tools** is optional (or has a Zod default), so `{}` is a valid call:
- `get_connector_status`
- `get_my_account`
- `search_leads`
- `get_my_assigned_leads`
- `search_employees`
- `get_attendance_summary`
- `get_attendance_records`
- `search_calling_records`
- `get_calling_summary`
- `get_calling_campaigns`
- `get_sales_summary`
- `get_subscriptions`
- `search_prospects`

### 2. Tools That Require IDs
These **2 tools** fail Zod validation if their required ID argument is omitted:
- `get_lead_details` — requires `lead_id` (`number`, positive integer)
- `get_calling_remarks_and_attempts` — requires `calling_id` (`number`, positive integer)

*(Tools with optional ID filters: `search_leads`, `get_my_assigned_leads`, `get_attendance_summary`, `search_calling_records`, `get_calling_campaigns`, `get_calling_remarks_and_attempts`, `get_subscriptions`.)*

### 3. Tools Supporting Date Filters
- `search_leads`: `date_from` (`YYYY-MM-DD`), `date_to` (`YYYY-MM-DD`), plus `filter_type` (`today_followups | under_process | today_completed | today_pending | today_new`)
- `get_my_assigned_leads`: `filter_type` (`today_followups | under_process | today_completed | today_pending | today_new`)
- `get_attendance_summary`: `date` (`YYYY-MM-DD`, for `organization_daily`), `month` (`YYYY-MM`, for `my` and `organization_monthly`)
- `get_attendance_records`: `month` (`1..12`) and `year` (`2020..2100`, both must be provided together to override the current month)
- `search_calling_records`: `scope: "todays"` filters to calls due today or earlier (`next_followup_date <= today`)

### 4. Tools Supporting Pagination
- `search_leads`: `page` (default `1`), `per_page` (default `10`, max `50`)
- `get_my_assigned_leads`: `page` (default `1`), `per_page` (default `10`, max `50`)
- `get_attendance_records`: `per_page` (default `31`, max `100`) *(Note: `AttendanceController::getHistory` returns all days of the month in `data` alongside `current_page`/`last_page`/`per_page`/`total` metadata; `page` is not exposed in the tool schema)*
- `search_calling_records`: `page` (default `1`), `per_page` (default `10`, max `50`)
- `get_calling_campaigns`: `page` (default `1`), `per_page` (default `10`, max `50`) *(applies when `campaign_id` or `list_id` is passed)*
- `get_subscriptions`: `page` (default `1`), `per_page` (default `15`, max `50`)
- `search_prospects`: `page` (default `1`), `per_page` (default `20`, max `50`)

*(Limit-only tools without `page`: `search_employees` uses `limit` (default `25`, max `100`) sliced client-side from `GET /employees`; `get_calling_summary` uses `recentAttemptsLimit` (default `10`, max `50`); `get_calling_remarks_and_attempts` uses `attempts_limit` (default `20`, max `50`).)*

### 5. Tools Scoped to the Authenticated User
- `get_my_account` (`GET /user`, `GET /menus`)
- `search_leads` when `scope = "my"` (default) (`GET /leads/my-leads`)
- `get_my_assigned_leads` (`GET /leads/my-leads` when `assigned_to_me`, `GET /leads/assigned-leads` when `assigned_by_me`)
- `get_attendance_summary` when `scope = "my"` (default) (`GET /attendance/today-status`, `GET /attendance/history`)
- `get_attendance_records` (`GET /attendance/history`)
- `search_calling_records` when `scope` is `"my"`, `"todays"`, or `"converted"`
- `get_calling_summary` (locked/today/converted counts are user-scoped; `calling/attempts` is user-scoped for non-admin `role_id != 1`, tenant-wide for `role_id == 1`; `campaign-filters` is tenant-wide)
- `get_sales_summary` when `scope = "my"` (`leadStats`/`statusCounts` are user-scoped; `/subscriptions/stats` is always user-scoped)
- `get_subscriptions` (`GET /subscriptions` scopes `user_id` to the authenticated user)

### 6. Tools Retrieving Organization-Wide (Tenant-Wide) Data
Subject to the authenticated Workorio account's role/middleware permissions in Laravel:
- `search_leads` with `scope = "all"` (`GET /leads/all-leads`)
- `get_lead_details` (`GET /leads/{id}` — queries `SalesRecord::find($id)` across the tenant DB; **not** restricted by `user_id` in Laravel)
- `search_employees` (`GET /employees` — returns all tenant employees)
- `get_attendance_summary` with `scope = "organization_daily"` or `"organization_monthly"` (`AttendanceReportApiController::checkAdminPermission()` currently returns `true` for any authenticated tenant user in Laravel)
- `search_calling_records` with `scope = "all"` (`GET /calling/all`)
- `get_calling_campaigns` (`GET /calling/campaign-filters`, `GET /calling/master`)
- `get_calling_remarks_and_attempts` (`GET /calling/{id}/remarks` is tenant-wide; `GET /calling/attempts` is user-scoped when `role_id != 1` and tenant-wide when `role_id == 1`)
- `get_sales_summary` with `scope = "all"` (`salesPipelineStats` and `salesStatusCounts` are tenant-wide; `subscriptionStats` remains user-scoped)
- `search_prospects` (`GET /prospects` — searches all tenant `Prospectus` rows)

*(Note: `get_connector_status` reads only MCP server configuration and does not call Laravel.)*

---

## Common Error Format (All Workorio API Tools)

When any Workorio API tool catches an error via `formatToolError()` (`src/utils/errors.ts`), it returns an MCP tool error result (`isError: true`) whose `content[0].text` is JSON:

```json
{
  "error": "WORKORIO_AUTH_ERROR | WORKORIO_FORBIDDEN | WORKORIO_NOT_FOUND | WORKORIO_VALIDATION_ERROR | WORKORIO_RATE_LIMITED | WORKORIO_TIMEOUT | WORKORIO_NETWORK_ERROR | WORKORIO_SERVER_ERROR | WORKORIO_NOT_CONFIGURED | WORKORIO_API_ERROR",
  "message": "Human-readable error message",
  "statusCode": 401,
  "retryable": false,
  "details": {}
}
```
*(Note: `statusCode` and `details` are omitted when `undefined`.)*

---

## Detailed Tool Reference

---

### 1. `get_connector_status`
- **Source:** `src/tools/system/get-connector-status.ts`
- **Purpose:** Returns live configuration and readiness status of the caller's scoped `WorkorioApiClient` and server (without exposing secrets), and lists domain tools pending endpoint verification.
- **Read-Only / Modifications:** Read-only (`readOnlyHint: true`, `destructiveHint: false`).
- **Idempotent:** Yes (`idempotentHint: true`).
- **Laravel API Endpoint(s) Called:** None (local in-process status check via `WorkorioApiClient.getStatus()`).
- **HTTP Method:** N/A (served over MCP `POST /mcp`).
- **Input Parameters:**

| Parameter | Type | Required | Default | Allowed Values / Constraints |
|---|---|---|---|---|
| `includePendingTools` | `boolean` | Optional | `true` | `true` or `false` |

- **Valid JSON Example:**
```json
{
  "includePendingTools": true
}
```
- **Response Structure (`content[0].text` JSON):**
```json
{
  "service": "workorio-mcp",
  "readOnlyMode": true,
  "workorioApi": {
    "configured": true,
    "hasBaseUrl": true,
    "hasTenantId": true,
    "hasToken": true,
    "baseUrlHost": "127.0.0.1:8000",
    "timeoutMs": 10000
  },
  "pendingToolsCount": 2,
  "pendingTools": [
    {
      "name": "get_employee_details",
      "domain": "employees",
      "status": "pending_endpoint_verification",
      "requiredInfo": "..."
    }
  ]
}
```
- **When Claude Should Use It:** When verifying whether the Workorio MCP connector is configured and ready before running Workorio data queries, or when explaining why a pending tool is unavailable.

---

### 2. `get_my_account`
- **Source:** `src/tools/account/get-my-account.ts`
- **Purpose:** Retrieves the authenticated Workorio user's profile, role/manager flags, module enablement flags, and optionally authorized navigation menu sections.
- **Read-Only / Modifications:** Read-only (`readOnlyHint: true`, `destructiveHint: false`).
- **Idempotent:** Yes (`idempotentHint: true`).
- **Laravel API Endpoint(s) Called:**
  - `GET /api/user` (always)
  - `GET /api/menus` (only when `includeMenus` is `true`)
- **HTTP Method:** `GET`
- **Input Parameters:**

| Parameter | Type | Required | Default | Allowed Values / Constraints |
|---|---|---|---|---|
| `includeMenus` | `boolean` | Optional | `false` | `true` or `false` |

- **Valid JSON Example:**
```json
{
  "includeMenus": true
}
```
- **Response Structure (`content[0].text` JSON):**
```json
{
  "account": {
    "id": 27,
    "employeeId": null,
    "roleId": 1,
    "name": "Demo User",
    "email": "user@example.com",
    "username": "demo",
    "isManager": false,
    "modules": {
      "sales": true,
      "tasks": true,
      "attendance": true,
      "worklog": true,
      "indiaMart": false,
      "calendar": true
    }
  },
  "menus": []
}
```
*(Note: `menus` is omitted when `includeMenus` is `false`. Exact `role_name` and `permissions[]` are only returned by `POST /api/login` in Laravel, not `GET /api/user`.)*
- **When Claude Should Use It:** When the user asks *"Who am I logged in as in Workorio?"*, *"Show my Workorio account details"*, or *"Which modules/menus do I have access to?"*.

---

### 3. `search_leads`
- **Source:** `src/tools/leads/search-leads.ts`
- **Purpose:** Searches CRM leads (`SalesRecord`) by free-text query, status, followup bucket, location, business type, source, product, or creation/followup date range.
- **Read-Only / Modifications:** Read-only (`readOnlyHint: true`, `destructiveHint: false`).
- **Idempotent:** Yes (`idempotentHint: true`).
- **Laravel API Endpoint(s) Called:**
  - `GET /api/leads/my-leads` when `scope = "my"`
  - `GET /api/leads/all-leads` when `scope = "all"`
- **HTTP Method:** `GET`
- **Input Parameters:**

| Parameter | Type | Required | Default | Allowed Values / Constraints |
|---|---|---|---|---|
| `scope` | `enum (string)` | Optional | `"my"` | `"my"`, `"all"` |
| `search` | `string` | Optional | — | Trimmed, max length `200` |
| `status_id` | `number` (coerced int) | Optional | — | Positive integer (`> 0`) |
| `filter_type` | `enum (string)` | Optional | — | `"today_followups"`, `"under_process"`, `"today_completed"`, `"today_pending"`, `"today_new"` |
| `state_id` | `number` (coerced int) | Optional | — | Positive integer (`> 0`) |
| `city_id` | `number` (coerced int) | Optional | — | Positive integer (`> 0`) |
| `business_type_id` | `number` (coerced int) | Optional | — | Positive integer (`> 0`) |
| `lead_source_id` | `number` (coerced int) | Optional | — | Positive integer (`> 0`) |
| `products_id` | `number` (coerced int) | Optional | — | Positive integer (`> 0`) |
| `date_from` | `string` | Optional | — | Regex `^\d{4}-\d{2}-\d{2}$` (`YYYY-MM-DD`). Note: filters `createdat >= date_from` on `my-leads`, but `next_follow_up_date >= date_from` on `all-leads` (Laravel `LeadApiController`). |
| `date_to` | `string` | Optional | — | Regex `^\d{4}-\d{2}-\d{2}$` (`YYYY-MM-DD`). Same Laravel column difference (`createdat` vs `next_follow_up_date`). |
| `page` | `number` (coerced int) | Optional | `1` | Positive integer (`>= 1`) |
| `per_page` | `number` (coerced int) | Optional | `10` | Positive integer `1..50` |

- **Valid JSON Example:**
```json
{
  "scope": "all",
  "search": "Nilesh",
  "filter_type": "today_followups",
  "page": 1,
  "per_page": 10
}
```
- **Response Structure (`content[0].text` JSON):**
```json
{
  "scope": "all",
  "pagination": {
    "currentPage": 1,
    "lastPage": 5,
    "perPage": 10,
    "total": 48
  },
  "leads": [
    {
      "id": 5691,
      "leads_name": "Nilesh",
      "contact_person": "...",
      "contact_number": "...",
      "status": {},
      "product": {},
      "lead_source": {},
      "latest_remark": {}
    }
  ]
}
```
- **When Claude Should Use It:** When the user asks to find a lead by name, phone, email, company, or today's follow-up status (e.g., *"Find the lead for Acme Traders"* or *"Show today's pending follow-up leads"*).

---

### 4. `get_lead_details`
- **Source:** `src/tools/leads/get-lead-details.ts`
- **Purpose:** Fetches full CRM details, related entities (status, prospectus, city, state, business type, lead source, product/service, owner, creator log), and complete remark history for one lead.
- **Read-Only / Modifications:** Read-only (`readOnlyHint: true`, `destructiveHint: false`).
- **Idempotent:** Yes (`idempotentHint: true`).
- **Laravel API Endpoint(s) Called:** `GET /api/leads/{id}` (where `{id}` = `lead_id`)
- **HTTP Method:** `GET`
- **Input Parameters:**

| Parameter | Type | Required | Default | Allowed Values / Constraints |
|---|---|---|---|---|
| `lead_id` | `number` (coerced int) | **Required** | — | Positive integer (`> 0`) |

- **Valid JSON Example:**
```json
{
  "lead_id": 5691
}
```
- **Response Structure (`content[0].text` JSON):**
Returns the raw `res.data` object from Laravel (`SalesRecord` with eager-loaded relations):
```json
{
  "id": 5691,
  "user_id": 12,
  "leads_name": "...",
  "contact_person": "...",
  "contact_number": "...",
  "email": "...",
  "next_follow_up_date": "2026-12-18",
  "status": {},
  "prospectus": {},
  "product": {},
  "lead_source": {},
  "latest_remark": {},
  "remarks": []
}
```
- **When Claude Should Use It:** After `search_leads` or `get_my_assigned_leads` returns a lead ID and the user asks *"Show me all remarks and full details for lead 5691"*.

---

### 5. `get_my_assigned_leads`
- **Source:** `src/tools/leads/get-my-assigned-leads.ts`
- **Purpose:** Retrieves leads assigned *to* the authenticated user (or leads the user assigned *out* to others), optionally paired with summary KPIs and per-status counts.
- **Read-Only / Modifications:** Read-only (`readOnlyHint: true`, `destructiveHint: false`).
- **Idempotent:** Yes (`idempotentHint: true`).
- **Laravel API Endpoint(s) Called:**
  - When `direction = "assigned_to_me"`: `GET /api/leads/my-leads`, plus `GET /api/leads/stats` and `GET /api/leads/status-counts` (if `includeStats` is `true`)
  - When `direction = "assigned_by_me"`: `GET /api/leads/assigned-leads`, plus `GET /api/leads/assigned-stats` and `GET /api/leads/assigned-status-counts` (if `includeStats` is `true`)
- **HTTP Method:** `GET`
- **Input Parameters:**

| Parameter | Type | Required | Default | Allowed Values / Constraints |
|---|---|---|---|---|
| `direction` | `enum (string)` | Optional | `"assigned_to_me"` | `"assigned_to_me"`, `"assigned_by_me"` |
| `status_id` | `number` (coerced int) | Optional | — | Positive integer (`> 0`) |
| `filter_type` | `enum (string)` | Optional | — | `"today_followups"`, `"under_process"`, `"today_completed"`, `"today_pending"`, `"today_new"` |
| `search` | `string` | Optional | — | Trimmed, max length `200` |
| `page` | `number` (coerced int) | Optional | `1` | Positive integer (`>= 1`) |
| `per_page` | `number` (coerced int) | Optional | `10` | Positive integer `1..50` |
| `includeStats` | `boolean` | Optional | `true` | `true` or `false` |

- **Valid JSON Example:**
```json
{
  "direction": "assigned_to_me",
  "includeStats": true,
  "page": 1,
  "per_page": 10
}
```
- **Response Structure (`content[0].text` JSON):**
```json
{
  "direction": "assigned_to_me",
  "pagination": {
    "currentPage": 1,
    "lastPage": 1,
    "perPage": 10,
    "total": 0
  },
  "summaryStats": {
    "today_followups": 0,
    "under_process": 0,
    "today_completed": 0,
    "today_pending": 0,
    "today_new": 0
  },
  "statusCounts": [
    { "id": 1, "status_name": "...", "count": 0 }
  ],
  "leads": []
}
```
*(Note: `summaryStats` and `statusCounts` are omitted when `includeStats` is `false`.)*
- **When Claude Should Use It:** When the user asks *"How many leads are assigned to me?"*, *"Show my assigned leads and status breakdown"*, or *"Which leads did I assign to my team?"*.

---

### 6. `search_employees`
- **Source:** `src/tools/employees/search-employees.ts`
- **Purpose:** Searches the Workorio employee directory and returns organization-wide active/inactive headcount statistics (with `face_embeddings` stripped from returned records).
- **Read-Only / Modifications:** Read-only (`readOnlyHint: true`, `destructiveHint: false`).
- **Idempotent:** Yes (`idempotentHint: true`).
- **Laravel API Endpoint(s) Called:** `GET /api/employees`
- **HTTP Method:** `GET`
- **Input Parameters:**

| Parameter | Type | Required | Default | Allowed Values / Constraints |
|---|---|---|---|---|
| `search` | `string` | Optional | — | Trimmed, max length `200` (matches name, email, phone, or `employee_code`) |
| `status` | `enum (string)` | Optional | — | `"active"`, `"inactive"` |
| `limit` | `number` (coerced int) | Optional | `25` | Positive integer `1..100` (applied in MCP after fetching `GET /employees`) |

- **Valid JSON Example:**
```json
{
  "search": "Rahul",
  "status": "active",
  "limit": 10
}
```
- **Response Structure (`content[0].text` JSON):**
```json
{
  "stats": {
    "total": 22,
    "active": 20,
    "inactive": 2
  },
  "returnedCount": 1,
  "totalMatched": 1,
  "employees": [
    {
      "id": 5,
      "employee_code": "EMP005",
      "name": "Rahul",
      "email": "rahul@example.com",
      "phone": "...",
      "designation": "...",
      "department": "..."
    }
  ]
}
```
- **When Claude Should Use It:** When the user asks *"How many active employees do we have?"* or *"Find employee details for Rahul"* (since no `GET /employees/{id}` endpoint exists).

---

### 7. `get_attendance_summary`
- **Source:** `src/tools/employees/get-attendance-summary.ts`
- **Purpose:** Retrieves either the authenticated user's live today attendance status + monthly summary, or organization-wide daily/monthly attendance summaries.
- **Read-Only / Modifications:** Read-only (`readOnlyHint: true`, `destructiveHint: false`).
- **Idempotent:** Yes (`idempotentHint: true`).
- **Laravel API Endpoint(s) Called:**
  - `scope = "my"`: `GET /api/attendance/today-status` + `GET /api/attendance/history`
  - `scope = "organization_daily"`: `GET /api/attendance/report/date-wise`
  - `scope = "organization_monthly"`: `GET /api/attendance/report/monthly`
- **HTTP Method:** `GET`
- **Input Parameters:**

| Parameter | Type | Required | Default | Allowed Values / Constraints |
|---|---|---|---|---|
| `scope` | `enum (string)` | Optional | `"my"` | `"my"`, `"organization_daily"`, `"organization_monthly"` |
| `date` | `string` | Optional | Today (`YYYY-MM-DD`, UTC from `new Date().toISOString()`) | Regex `^\d{4}-\d{2}-\d{2}$` (used by `organization_daily`) |
| `month` | `string` | Optional | Current month (`YYYY-MM`) | Regex `^\d{4}-\d{2}$` (used by `my` and `organization_monthly`) |
| `branch_id` | `number` (coerced int) | Optional | — | Positive integer (`> 0`) (`organization_*` scopes) |
| `department_id` | `number` (coerced int) | Optional | — | Positive integer (`> 0`) (`organization_*` scopes) |
| `status` | `string` | Optional | — | Max length `50` (`organization_*` scopes) |

- **Valid JSON Example:**
```json
{
  "scope": "organization_daily",
  "date": "2026-12-17"
}
```
- **Response Structure (`content[0].text` JSON):**
  - For `scope = "my"`:
```json
{
  "scope": "my",
  "month": "2026-12",
  "todayStatus": {
    "attendance": null,
    "working_hours": "0h 0m",
    "completed_hours": "0h 0m",
    "movements": [],
    "status": {},
    "cycles": {},
    "worklog_validation": {}
  },
  "monthlySummary": {
    "total_working_days": 20,
    "days_worked": 10,
    "days_absent": 0,
    "attendance_percentage": 100
  }
}
```
  - For `scope = "organization_daily"` or `"organization_monthly"`: `{ "scope": "...", ...res.data }` containing Laravel's `summary` and `data` arrays.
- **When Claude Should Use It:** When the user asks *"Did I punch in today?"*, *"What is my attendance summary for December?"*, or *"Who is present vs absent today across the company?"*.

---

### 8. `get_attendance_records`
- **Source:** `src/tools/employees/get-attendance-records.ts`
- **Purpose:** Retrieves day-by-day attendance records (status, holiday/Sunday/leave flags, working hours, movements) and monthly summary for the authenticated Workorio account.
- **Read-Only / Modifications:** Read-only (`readOnlyHint: true`, `destructiveHint: false`).
- **Idempotent:** Yes (`idempotentHint: true`).
- **Laravel API Endpoint(s) Called:** `GET /api/attendance/history`
- **HTTP Method:** `GET`
- **Input Parameters:**

| Parameter | Type | Required | Default | Allowed Values / Constraints |
|---|---|---|---|---|
| `month` | `number` (coerced int) | Optional | — | Integer `1..12` *(sent only if `year` is also provided; otherwise Laravel defaults to current month)* |
| `year` | `number` (coerced int) | Optional | — | Integer `2020..2100` *(sent only if `month` is also provided)* |
| `per_page` | `number` (coerced int) | Optional | `31` | Integer `1..100` |

- **Valid JSON Example:**
```json
{
  "month": 12,
  "year": 2026,
  "per_page": 31
}
```
- **Response Structure (`content[0].text` JSON):**
Returns the raw response from `GET /api/attendance/history`:
```json
{
  "data": [
    {
      "date": "2026-12-01",
      "display_date": "01 Dec",
      "day_name": "Tuesday",
      "is_sunday": false,
      "is_holiday": false,
      "is_leave": false,
      "status": "...",
      "code": "..."
    }
  ],
  "summary": {},
  "current_page": 1,
  "last_page": 1,
  "per_page": 31,
  "total": 31
}
```
- **When Claude Should Use It:** When the user asks *"Show my daily attendance log for this month"* or *"Which days was I absent or on leave in November?"*.

---

### 9. `search_calling_records`
- **Source:** `src/tools/calling/search-calling-records.ts`
- **Purpose:** Searches telecalling contact records across the user's locked calls, today's follow-up calls, converted calls, or the tenant-wide calling pool.
- **Read-Only / Modifications:** Read-only (`readOnlyHint: true`, `destructiveHint: false`).
- **Idempotent:** Yes (`idempotentHint: true`).
- **Laravel API Endpoint(s) Called:**
  - `scope = "my"`: `GET /api/calling/my-calls`
  - `scope = "todays"`: `GET /api/calling/todays-calls`
  - `scope = "converted"`: `GET /api/calling/converted-calls`
  - `scope = "all"`: `GET /api/calling/all`
- **HTTP Method:** `GET`
- **Input Parameters:**

| Parameter | Type | Required | Default | Allowed Values / Constraints |
|---|---|---|---|---|
| `scope` | `enum (string)` | Optional | `"my"` | `"my"`, `"todays"`, `"converted"`, `"all"` |
| `search` | `string` | Optional | — | Trimmed, max length `200` |
| `campaign_id` | `number` (coerced int) | Optional | — | Positive integer (`> 0`). Sent only when `scope !== "all"`. |
| `state_name` | `string` | Optional | — | Trimmed, max length `100` (exact state name match) |
| `city_name` | `string` | Optional | — | Trimmed, max length `100` (exact city name match) |
| `calling_type_id` | `number` (coerced int) | Optional | — | Positive integer (`> 0`) |
| `page` | `number` (coerced int) | Optional | `1` | Positive integer (`>= 1`) |
| `per_page` | `number` (coerced int) | Optional | `10` | Positive integer `1..50` |

- **Valid JSON Example:**
```json
{
  "scope": "todays",
  "search": "98765",
  "page": 1,
  "per_page": 10
}
```
- **Response Structure (`content[0].text` JSON):**
```json
{
  "scope": "todays",
  "pagination": {
    "currentPage": 1,
    "lastPage": 1,
    "perPage": 10,
    "total": 3
  },
  "records": []
}
```
- **When Claude Should Use It:** When the user asks *"Show my telecalling calls due today"*, *"Search calling records for this phone number"*, or *"Show my converted calling leads"*.

---

### 10. `get_calling_summary`
- **Source:** `src/tools/calling/get-calling-summary.ts`
- **Purpose:** Aggregates telecalling workload counts (my locked calls, today's follow-up calls, converted calls, campaign/list counts) and recent device-verified call attempts.
- **Read-Only / Modifications:** Read-only (`readOnlyHint: true`, `destructiveHint: false`).
- **Idempotent:** Yes (`idempotentHint: true`).
- **Laravel API Endpoint(s) Called (5 parallel `GET` requests):**
  - `GET /api/calling/my-calls?per_page=1`
  - `GET /api/calling/todays-calls?per_page=1`
  - `GET /api/calling/converted-calls?per_page=1`
  - `GET /api/calling/campaign-filters`
  - `GET /api/calling/attempts?limit=<recentAttemptsLimit>`
- **HTTP Method:** `GET`
- **Input Parameters:**

| Parameter | Type | Required | Default | Allowed Values / Constraints |
|---|---|---|---|---|
| `recentAttemptsLimit` | `number` (coerced int) | Optional | `10` | Integer `1..50` |

- **Valid JSON Example:**
```json
{
  "recentAttemptsLimit": 10
}
```
- **Response Structure (`content[0].text` JSON):**
```json
{
  "counts": {
    "myLockedCalls": 0,
    "todaysFollowupCalls": 0,
    "convertedCalls": 0,
    "totalCampaigns": 13,
    "totalCallingLists": 12,
    "totalCallAttemptsVisible": 25
  },
  "campaigns": [
    { "id": 1, "name": "Campaign Name" }
  ],
  "recentCallAttempts": []
}
```
- **When Claude Should Use It:** When the user asks *"Summarize my calling activity"*, *"How many calls do I have today?"*, or *"Show my recent call attempts"*.

---

### 11. `get_calling_campaigns`
- **Source:** `src/tools/calling/get-calling-campaigns.ts`
- **Purpose:** Lists all telecalling campaigns and uploaded calling lists, and optionally fetches paginated contacts belonging to a specific campaign or list.
- **Read-Only / Modifications:** Read-only (`readOnlyHint: true`, `destructiveHint: false`).
- **Idempotent:** Yes (`idempotentHint: true`).
- **Laravel API Endpoint(s) Called:**
  - `GET /api/calling/campaign-filters` (always)
  - `GET /api/calling/master` (only when `campaign_id` or `list_id` is supplied)
- **HTTP Method:** `GET`
- **Input Parameters:**

| Parameter | Type | Required | Default | Allowed Values / Constraints |
|---|---|---|---|---|
| `campaign_id` | `number` (coerced int) | Optional | — | Positive integer (`> 0`) |
| `list_id` | `number` (coerced int) | Optional | — | Positive integer (`> 0`) |
| `page` | `number` (coerced int) | Optional | `1` | Positive integer (`>= 1`) *(used when `campaign_id` or `list_id` is provided)* |
| `per_page` | `number` (coerced int) | Optional | `10` | Positive integer `1..50` *(used when `campaign_id` or `list_id` is provided)* |

- **Valid JSON Example:**
```json
{
  "campaign_id": 1,
  "page": 1,
  "per_page": 10
}
```
- **Response Structure (`content[0].text` JSON):**
```json
{
  "campaigns": [{ "id": 1, "name": "..." }],
  "lists": [{ "id": 1, "name": "..." }],
  "campaignContacts": {
    "pagination": {
      "currentPage": 1,
      "lastPage": 4,
      "perPage": 10,
      "total": 35
    },
    "data": []
  }
}
```
*(Note: `campaignContacts` is omitted if neither `campaign_id` nor `list_id` is passed.)*
- **When Claude Should Use It:** When the user asks *"What calling campaigns exist?"* or *"Show contacts inside campaign 1"*.

---

### 12. `get_calling_remarks_and_attempts`
- **Source:** `src/tools/calling/get-calling-remarks-and-attempts.ts`
- **Purpose:** Retrieves a specific calling contact's profile, disposition status, remark history, and device-verified call attempt logs.
- **Read-Only / Modifications:** Read-only (`readOnlyHint: true`, `destructiveHint: false`).
- **Idempotent:** Yes (`idempotentHint: true`).
- **Laravel API Endpoint(s) Called:**
  - `GET /api/calling/{id}/remarks` (with optional `campaign_id` query param)
  - `GET /api/calling/attempts` (with `calling_id`, optional `calling_campaign_id`, and `limit`)
- **HTTP Method:** `GET`
- **Input Parameters:**

| Parameter | Type | Required | Default | Allowed Values / Constraints |
|---|---|---|---|---|
| `calling_id` | `number` (coerced int) | **Required** | — | Positive integer (`> 0`) |
| `campaign_id` | `number` (coerced int) | Optional | — | Positive integer (`> 0`) |
| `attempts_limit` | `number` (coerced int) | Optional | `20` | Integer `1..50` |

- **Valid JSON Example:**
```json
{
  "calling_id": 101,
  "campaign_id": 1,
  "attempts_limit": 20
}
```
- **Response Structure (`content[0].text` JSON):**
```json
{
  "contact": {
    "id": 101,
    "name": "...",
    "phone": "...",
    "campaign_name": "...",
    "status_name": "..."
  },
  "remarks": [
    { "id": 1, "date": "...", "remark": "...", "user": "..." }
  ],
  "callAttempts": {
    "total": 2,
    "items": []
  }
}
```
*(Caveat observed in `CallingApiController::getCallAttempts`: non-admin users `role_id != 1` only see their own attempts; if `campaign_id` is passed, attempts with `null` or a different `calling_campaign_id` are filtered out.)*
- **When Claude Should Use It:** When the user asks *"Show all remarks and call attempt history for calling contact 101"*.

---

### 13. `get_sales_summary`
- **Source:** `src/tools/sales/get-sales-summary.ts`
- **Purpose:** Retrieves CRM sales pipeline summary metrics (`SalesRecord` bucket counts), per-status lead counts, and subscription renewal KPIs.
- **Read-Only / Modifications:** Read-only (`readOnlyHint: true`, `destructiveHint: false`).
- **Idempotent:** Yes (`idempotentHint: true`).
- **Laravel API Endpoint(s) Called:**
  - `scope = "my"`: `GET /api/leads/stats`, `GET /api/leads/status-counts`, `GET /api/subscriptions/stats`
  - `scope = "all"`: `GET /api/leads/all-stats`, `GET /api/leads/all-status-counts`, `GET /api/subscriptions/stats`
- **HTTP Method:** `GET`
- **Input Parameters:**

| Parameter | Type | Required | Default | Allowed Values / Constraints |
|---|---|---|---|---|
| `scope` | `enum (string)` | Optional | `"my"` | `"my"`, `"all"` *(applies to `salesPipelineStats` and `salesStatusCounts`; `subscriptionStats` is always scoped to the authenticated user in Laravel)* |

- **Valid JSON Example:**
```json
{
  "scope": "all"
}
```
- **Response Structure (`content[0].text` JSON):**
```json
{
  "scope": "all",
  "salesPipelineStats": {
    "today_followups": 0,
    "under_process": 0,
    "today_completed": 0,
    "today_pending": 0,
    "today_new": 0
  },
  "salesStatusCounts": [
    { "id": 1, "status_name": "...", "count": 0 }
  ],
  "subscriptionStats": {
    "total_customers": 0,
    "total_subscriptions": 0,
    "coming_due": 0,
    "overdue": 0
  }
}
```
- **When Claude Should Use It:** When the user asks *"Give me a sales and subscription overview"* or *"How many renewals are overdue or due soon?"*.

---

### 14. `get_subscriptions`
- **Source:** `src/tools/sales/get-subscriptions.ts`
- **Purpose:** Lists recurring customer subscriptions owned by the authenticated Workorio account, with optional customer/status/product filters and customer-grouped view.
- **Read-Only / Modifications:** Read-only (`readOnlyHint: true`, `destructiveHint: false`).
- **Idempotent:** Yes (`idempotentHint: true`).
- **Laravel API Endpoint(s) Called:** `GET /api/subscriptions`
- **HTTP Method:** `GET`
- **Input Parameters:**

| Parameter | Type | Required | Default | Allowed Values / Constraints |
|---|---|---|---|---|
| `search` | `string` | Optional | — | Trimmed, max length `200` (used when `view_group = true` in Laravel `SubscriptionApiController`; behavior on `view_group = false` cannot be confirmed from `getSubscriptions` lines 1–100 alone without reading past line 100) |
| `status` | `string` | Optional | — | Trimmed, max length `100` |
| `product_id` | `number` (coerced int) | Optional | — | Positive integer (`> 0`) |
| `is_active` | `boolean` | Optional | — | `true` or `false` |
| `view_group` | `boolean` | Optional | `false` | `true` or `false` (converted to `1` or omitted when calling Laravel) |
| `page` | `number` (coerced int) | Optional | `1` | Positive integer (`>= 1`) |
| `per_page` | `number` (coerced int) | Optional | `15` | Positive integer `1..50` |

- **Valid JSON Example:**
```json
{
  "is_active": true,
  "view_group": false,
  "page": 1,
  "per_page": 15
}
```
- **Response Structure (`content[0].text` JSON):**
```json
{
  "pagination": {
    "currentPage": 1,
    "lastPage": 1,
    "perPage": 15,
    "total": 0
  },
  "subscriptions": []
}
```
- **When Claude Should Use It:** When the user asks *"Show my active customer subscriptions"* or *"Which customers have recurring subscriptions?"*.

---

### 15. `search_prospects`
- **Source:** `src/tools/sales/search-prospects.ts`
- **Purpose:** Searches CRM prospect/company master records (`Prospectus`) by name, contact person, phone, or email.
- **Read-Only / Modifications:** Read-only (`readOnlyHint: true`, `destructiveHint: false`).
- **Idempotent:** Yes (`idempotentHint: true`).
- **Laravel API Endpoint(s) Called:** `GET /api/prospects`
- **HTTP Method:** `GET`
- **Input Parameters:**

| Parameter | Type | Required | Default | Allowed Values / Constraints |
|---|---|---|---|---|
| `search` | `string` | Optional | — | Trimmed, max length `200` |
| `page` | `number` (coerced int) | Optional | `1` | Positive integer (`>= 1`) |
| `per_page` | `number` (coerced int) | Optional | `20` | Positive integer `1..50` |

- **Valid JSON Example:**
```json
{
  "search": "Tech",
  "page": 1,
  "per_page": 20
}
```
- **Response Structure (`content[0].text` JSON):**
```json
{
  "pagination": {
    "currentPage": 1,
    "lastPage": 3,
    "perPage": 20,
    "total": 52
  },
  "prospects": [
    {
      "id": 10,
      "prospectus_name": "...",
      "contact_person": "...",
      "contact_number": "...",
      "email": "...",
      "state": {},
      "city": {},
      "business_type": {}
    }
  ]
}
```
- **When Claude Should Use It:** When the user asks *"Find prospect/company records matching 'Tech'"*.

---

## Known Endpoint Limitations & Missing APIs

1. **Pending Tools (`PENDING_WORKORIO_TOOLS` in `src/tools/index.ts`):**
   - `get_employee_details` (`src/tools/employees/index.ts`): No `GET /api/employees/{id}` route exists in `api.php` (only `GET /employees`, `POST /employees`, `PUT /employees/{id}`, `DELETE /employees/{id}`). Use `search_employees` instead.
   - `get_calling_performance` (`src/tools/calling/index.ts`): No calling performance/analytics REST endpoint exists in `api.php`.
2. **No `/api/sales/*` Prefix:** `api.php` has no `/api/sales/summary` or `/api/sales/records` endpoints; CRM sales records (`SalesRecord`) are exposed under `/api/leads/*` (`search_leads`, `get_my_assigned_leads`, `get_sales_summary`) and recurring revenue under `/api/subscriptions/*`.
3. **Impersonation / Role Guard Caveats Observed in Laravel:**
   - `get_attendance_summary` deliberately omits `GET /api/attendance/report/user-wise` because that endpoint takes an arbitrary `user_id`.
   - `AttendanceReportApiController::checkAdminPermission()` currently returns `true` for all authenticated tenant users in Laravel.
   - `LeadApiController::show()` (`GET /api/leads/{id}`) and `CallingApiController::getRemarks()` (`GET /api/calling/{id}/remarks`) look up records by ID across the tenant database without filtering by `user_id`.
   - `GET /api/user` does not return `role_name`, `permissions`, or `feature_flags` (those are only returned by `POST /api/login`).
4. **Additional Read-Only `api.php` Modules Not Yet Exposed as MCP Tools:**
   - Reference dropdowns (`/leads/filter-options`, `/calling/filter-options`, `/employees/birthdays`), team/followup lead queues (`/leads/team-leads`, `/leads/followup-leads`), and ERP modules (`/projects/*`, `/tasks/*`, `/worklog/*`, `/leave/*`, `/petty-cash/*`, `/calendar/*`, `/holidays/upcoming`, `/payroll/report`, `/tracking/report/*`, `/whatsapp-campaigns/report`).
5. **Runtime/Network Behavior Not Verified From Code Alone:** Exact field-level nullability of every nested Laravel Eloquent relation depends on tenant database row contents, and live access to organization-wide routes in production depends on any future middleware or role-check changes in Laravel.
