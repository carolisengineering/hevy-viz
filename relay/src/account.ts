import { redirect, signInUrl } from "./auth.ts";
import { cookieHeader, readSession, SESSION_COOKIE, type Session } from "./cookies.ts";
import type { Env } from "./env.ts";
import { escapeHtml, forbiddenPage, page, SIGN_OUT_FORM, signInExpiredPage } from "./pages.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// "last seen 5 min ago", rounded down to a whole unit and never below 1 min.
// Null when the computer has never connected.
export function lastSeenText(lastSeenAt: number | null, now = Date.now()): string | null {
  if (lastSeenAt === null) return null;
  const elapsed = Math.max(0, now - lastSeenAt);
  if (elapsed >= DAY) {
    const days = Math.floor(elapsed / DAY);
    return `last seen ${days} ${days === 1 ? "day" : "days"} ago`;
  }
  if (elapsed >= HOUR) return `last seen ${Math.floor(elapsed / HOUR)} h ago`;
  return `last seen ${Math.max(1, Math.floor(elapsed / MINUTE))} min ago`;
}

const relayFor = (env: Env, sub: string) => env.USER_RELAY.get(env.USER_RELAY.idFromName(sub));

const STEPS = [
  "Clone hevy-viz and run <code>npm install</code>.",
  "Run <code>npm run sync</code> to fetch your training data.",
  "Run <code>npm run connect</code> and enter the code it shows at the link page.",
  "In claude.ai, add a custom connector with the URL",
];

async function statusSection(env: Env, session: Session): Promise<string> {
  const status = await relayFor(env, session.sub).status();
  let text: string;
  if (!status.linked) text = "No computer linked yet";
  else if (status.connected) text = "Computer connected";
  else {
    const seen = lastSeenText(status.lastSeenAt);
    text = seen ? `Computer not connected, ${seen}` : "Computer not connected";
  }
  const unlink = status.linked
    ? `\n<form method="post" action="/account/unlink"><button type="submit">Unlink computer</button></form>`
    : "";
  return `<h2>Signed in as ${escapeHtml(session.email)}</h2>
<p>${escapeHtml(text)}</p>${unlink}
<p><a href="/link">Link a computer</a> · <a href="/account/delete">Delete account</a></p>
${SIGN_OUT_FORM}`;
}

// GET /
export async function startPage(request: Request, env: Env): Promise<Response> {
  const session = await readSession(request, env);
  const account = session
    ? await statusSection(env, session)
    : `<p><a href="${escapeHtml(signInUrl("/"))}">Sign in with Google</a></p>`;
  const steps = STEPS.map((step, i) =>
    i === STEPS.length - 1 ? `<li>${step} <code>${escapeHtml(env.RELAY_ORIGIN)}/mcp</code>.</li>` : `<li>${step}</li>`,
  ).join("\n");
  const body = `<h1>hevy-viz relay</h1>
<p>This relay lets a chatbot such as Claude reach the hevy-viz server running on your own computer, so you can ask questions about your training. It passes each question's tool call to your computer and the answer back.</p>
<h2>Set up</h2>
<ol>
${steps}
</ol>
${account}
<p><a href="/privacy">Privacy</a></p>`;
  return page("hevy-viz relay", body);
}

// GET /privacy
export function privacyPage(): Response {
  const body = `<h1>Privacy</h1>
<h2>What passes through</h2>
<p>Each question's tool call and its answer pass through this relay in transit only. The relay does not store or log them.</p>
<h2>What is stored</h2>
<p>The relay keeps, for each account: your Google account ID and email, a hash of your computer's connector token, when you linked and last connected, today's request counts, and how many times you opened the consent page this hour. It also keeps a record of each chatbot you allowed and hashes of its access tokens. Pending link codes are deleted when used or expired. When someone links a computer, the relay counts link attempts by IP address. Counts from earlier hours are deleted the next time anyone starts or finishes linking a computer.</p>
<p>Your computer also sends its tool list and version when it connects, and the relay keeps them.</p>
<h2>What never leaves your computer</h2>
<p>Your Hevy API key and your training data file never leave your computer. Only the answers to questions go out.</p>
<h2>The chatbot company</h2>
<p>The chatbot company receives the answers, as it does with any connector.</p>
<p>You can unlink your computer or delete your account at any time from the <a href="/">start page</a>.</p>`;
  return page("Privacy", body);
}

// The session and origin every account action requires. A Response means refuse.
async function authorizedSession(request: Request, env: Env): Promise<Session | Response> {
  if (request.headers.get("Origin") !== env.RELAY_ORIGIN) return forbiddenPage();
  return (await readSession(request, env)) ?? signInExpiredPage("/");
}

// POST /account/signout: ends the page session. No session or Origin check: signing
// out only removes this browser's cookie, and it should work even when already out.
export function signOut(): Response {
  return redirect("/", { "Set-Cookie": cookieHeader(SESSION_COOKIE, "", 0) }, 303);
}

// POST /account/unlink
export async function unlink(request: Request, env: Env): Promise<Response> {
  const session = await authorizedSession(request, env);
  if (session instanceof Response) return session;
  await relayFor(env, session.sub).unlink();
  return redirect("/");
}

// GET /account/delete
export async function deletePage(request: Request, env: Env): Promise<Response> {
  if (!(await readSession(request, env))) return redirect(signInUrl("/account/delete"));
  const body = `<h1>Delete your hevy-viz relay account? This unlinks your computer and signs every chatbot out.</h1>
<form method="post" action="/account/delete">
<button type="submit">Delete account</button> <a href="/">Cancel</a>
</form>`;
  return page("Delete account", body);
}

// POST /account/delete: revoke every grant, then wipe the account's storage.
export async function deleteAccount(request: Request, env: Env): Promise<Response> {
  const session = await authorizedSession(request, env);
  if (session instanceof Response) return session;
  let cursor: string | undefined;
  do {
    const grants = await env.OAUTH_PROVIDER.listUserGrants(session.sub, cursor ? { cursor } : undefined);
    for (const grant of grants.items) await env.OAUTH_PROVIDER.revokeGrant(grant.id, session.sub);
    cursor = grants.cursor;
  } while (cursor);
  // Forget approved link codes first: a poll between the two steps would otherwise re-link the account.
  await env.GATE.get(env.GATE.idFromName("global")).forget(session.sub);
  await relayFor(env, session.sub).deleteAccount();
  return page("Account deleted", `<h1>Your account is deleted.</h1>\n<p><a href="/">Go to the start page</a></p>`, {
    headers: { "Set-Cookie": cookieHeader(SESSION_COOKIE, "", 0) },
  });
}
