// Server-rendered pages: no scripts, no framework. Every value that came from
// a user, a client or Google goes through escapeHtml.

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

// Where forms may post. A page whose form ends in a redirect to another
// origin (the consent page) adds that origin, or browsers block the redirect.
const FORM_ACTION = ["'self'", "https://accounts.google.com"];

export function securityHeaders(formAction: string[] = []): Record<string, string> {
  const sources = [...FORM_ACTION, ...formAction].join(" ");
  return {
    "Content-Security-Policy": `default-src 'none'; style-src 'unsafe-inline'; form-action ${sources}; frame-ancestors 'none'`,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-store",
  };
}

const STYLE = `
:root { color-scheme: light dark; --paper: #fcf9f2; --ink: #0e4f86; --accent: #d81b60; }
@media (prefers-color-scheme: dark) { :root { --paper: #121a26; --ink: #cfe2f7; --accent: #ff5c93; } }
body { margin: 0; background: var(--paper); color: var(--ink); font: 16px/1.5 system-ui, sans-serif; }
main { max-width: 36rem; margin: 3rem auto; padding: 0 1.25rem; }
a { color: var(--accent); }
button { font: inherit; padding: 0.4rem 1rem; margin-right: 0.5rem; }
`;

export interface PageOptions {
  status?: number;
  // Extra headers such as cookies. The security headers and Content-Type replace any of the same name.
  headers?: HeadersInit;
  // Extra origins the page's forms may end up at (see FORM_ACTION).
  formAction?: string[];
}

// `body` is HTML the caller has already escaped.
export function page(title: string, body: string, options: PageOptions = {}): Response {
  const headers = new Headers(options.headers);
  for (const [name, value] of Object.entries(securityHeaders(options.formAction))) headers.set(name, value);
  headers.set("Content-Type", "text/html; charset=utf-8");
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} · hevy-viz relay</title>
<style>${STYLE}</style>
</head>
<body>
<main>
${body}
</main>
</body>
</html>
`;
  return new Response(html, { status: options.status ?? 200, headers });
}

// Shown wherever a page says who is signed in, for a borrowed phone or computer.
export const SIGN_OUT_FORM = `<form method="post" action="/account/signout"><button type="submit">Sign out</button></form>`;

export function notFoundPage(): Response {
  return page("Not found", `<h1>Not found</h1>\n<p><a href="/">Go to the start page</a></p>`, { status: 404 });
}

// A form post that needs a session and has none. At the consent page's Allow
// button (no `signInNext`) the user must restart from the chatbot; elsewhere
// they can sign in again and land back on `signInNext`.
export function signInExpiredPage(signInNext?: string): Response {
  const body = signInNext
    ? `<h1>Your sign-in expired</h1>
<p><a href="${escapeHtml(`/auth/google/start?next=${encodeURIComponent(signInNext)}`)}">Sign in again</a></p>`
    : `<h1>Your sign-in expired</h1>
<p>Start connecting again from your chatbot.</p>`;
  return page("Sign-in expired", body, { status: 401 });
}

export function forbiddenPage(): Response {
  return page("Not allowed", `<h1>Not allowed</h1>\n<p><a href="/">Go to the start page</a></p>`, { status: 403 });
}
