function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface LoginPageParams {
  txToken: string;
  clientName?: string | undefined;
  loginIdValue?: string | undefined;
  errorMessage?: string | undefined;
}

export function renderLoginPage(params: LoginPageParams): string {
  const safeTx = escapeHtml(params.txToken);
  const safeClient = escapeHtml(params.clientName?.trim() || 'Claude');
  const safeLoginId = escapeHtml(params.loginIdValue ?? '');
  const errorBlock = params.errorMessage
    ? `<div class="alert" role="alert">${escapeHtml(params.errorMessage)}</div>`
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Sign in to Workorio MCP</title>
  <style>
    :root {
      color-scheme: light;
      --bg: #f4f6f9;
      --card: #ffffff;
      --text: #111827;
      --muted: #4b5563;
      --border: #d1d5db;
      --primary: #1d4ed8;
      --primary-hover: #1e40af;
      --danger-bg: #fef2f2;
      --danger-border: #fecaca;
      --danger-text: #991b1b;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 20px;
    }
    .card {
      width: 100%;
      max-width: 420px;
      background: var(--card);
      border: 1px solid #e5e7eb;
      border-radius: 12px;
      padding: 28px;
      box-shadow: 0 10px 25px rgba(17, 24, 39, 0.08);
    }
    .brand {
      font-size: 13px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: var(--primary);
      margin-bottom: 6px;
    }
    h1 {
      margin: 0 0 8px 0;
      font-size: 22px;
      line-height: 1.3;
    }
    .subtitle {
      margin: 0 0 20px 0;
      font-size: 14px;
      line-height: 1.5;
      color: var(--muted);
    }
    .alert {
      background: var(--danger-bg);
      border: 1px solid var(--danger-border);
      color: var(--danger-text);
      border-radius: 8px;
      padding: 12px 14px;
      font-size: 14px;
      line-height: 1.4;
      margin-bottom: 18px;
    }
    label {
      display: block;
      font-size: 14px;
      font-weight: 600;
      margin-bottom: 6px;
    }
    input[type="text"],
    input[type="password"] {
      width: 100%;
      padding: 10px 12px;
      font-size: 15px;
      border: 1px solid var(--border);
      border-radius: 8px;
      margin-bottom: 16px;
      outline: none;
    }
    input[type="text"]:focus,
    input[type="password"]:focus {
      border-color: var(--primary);
      box-shadow: 0 0 0 3px rgba(29, 78, 216, 0.15);
    }
    button[type="submit"] {
      width: 100%;
      padding: 11px 16px;
      font-size: 15px;
      font-weight: 600;
      color: #ffffff;
      background: var(--primary);
      border: none;
      border-radius: 8px;
      cursor: pointer;
    }
    button[type="submit"]:hover {
      background: var(--primary-hover);
    }
    .footer-note {
      margin-top: 18px;
      font-size: 12px;
      line-height: 1.5;
      color: var(--muted);
      border-top: 1px solid #f3f4f6;
      padding-top: 14px;
    }
  </style>
</head>
<body>
  <main class="card">
    <div class="brand">Workorio MCP Connector</div>
    <h1>Administrator Sign In</h1>
    <p class="subtitle">
      Sign in with your Workorio credentials to authorize <strong>${safeClient}</strong>
      with read-only access to your organization data.
    </p>
    ${errorBlock}
    <form method="POST" action="/oauth/authorize" autocomplete="off">
      <input type="hidden" name="tx" value="${safeTx}" />
      <label for="login_id">Login ID</label>
      <input
        id="login_id"
        name="login_id"
        type="text"
        value="${safeLoginId}"
        placeholder="Email or username"
        autocomplete="username"
        required
        autofocus
      />
      <label for="password">Password</label>
      <input
        id="password"
        name="password"
        type="password"
        placeholder="Enter your Workorio password"
        autocomplete="current-password"
        required
      />
      <button type="submit">Sign in</button>
    </form>
    <p class="footer-note">
      Only Workorio users with the <strong>admin</strong> role can connect.
      Your Workorio password is sent securely to Workorio authentication and is never stored.
    </p>
  </main>
</body>
</html>`;
}

export function renderOAuthErrorPage(title: string, message: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)}</title>
  <style>
    body {
      margin: 0;
      min-height: 100vh;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: #f4f6f9;
      color: #111827;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 20px;
    }
    .card {
      width: 100%;
      max-width: 440px;
      background: #ffffff;
      border: 1px solid #fecaca;
      border-radius: 12px;
      padding: 28px;
      box-shadow: 0 10px 25px rgba(17, 24, 39, 0.08);
    }
    h1 { margin: 0 0 10px 0; font-size: 20px; color: #991b1b; }
    p { margin: 0; font-size: 14px; line-height: 1.5; color: #374151; }
  </style>
</head>
<body>
  <main class="card">
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(message)}</p>
  </main>
</body>
</html>`;
}
