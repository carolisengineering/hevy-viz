import { redirect, signInUrl } from "./auth.ts";
import { readSession } from "./cookies.ts";
import type { Env } from "./env.ts";
import { escapeHtml, forbiddenPage, page, SIGN_OUT_FORM, signInExpiredPage } from "./pages.ts";

const LINK_EXPIRES_IN = 600;
const POLL_INTERVAL = 5;

// POST /link/start: called by the connector, no session.
export async function linkStart(request: Request, env: Env): Promise<Response> {
  const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
  const started = await env.GATE.get(env.GATE.idFromName("global")).startLink(ip);
  if (!started) return Response.json({ error: "Too many link attempts; try again later." }, { status: 429 });
  return Response.json({
    device_code: started.deviceCode,
    user_code: started.userCode,
    verification_uri: `${env.RELAY_ORIGIN}/link`,
    expires_in: LINK_EXPIRES_IN,
    interval: POLL_INTERVAL,
  });
}

// POST /link/poll: called by the connector. A body that isn't JSON with a string
// `device_code` is treated like an unknown code: 410, so the connector starts over.
export async function linkPoll(request: Request, env: Env): Promise<Response> {
  let deviceCode: unknown;
  try {
    deviceCode = ((await request.json()) as { device_code?: unknown } | null)?.device_code;
  } catch {
    deviceCode = undefined;
  }
  const expired = () => Response.json({ status: "expired" }, { status: 410 });
  if (typeof deviceCode !== "string" || deviceCode === "") return expired();
  const result = await env.GATE.get(env.GATE.idFromName("global")).poll(deviceCode);
  if (result.status === "expired") return expired();
  if (result.status === "pending") return Response.json({ status: "pending" });
  const token = await env.USER_RELAY.get(env.USER_RELAY.idFromName(result.sub)).link(result.sub, result.email);
  return Response.json({ status: "approved", token, email: result.email, relay: env.RELAY_ORIGIN });
}

function linkForm(email: string, code: string, notice = ""): string {
  return `<h1>Link a computer to ${escapeHtml(email)}?</h1>${notice}
<form method="post" action="/link">
<p>Only enter a code shown by <code>npm run connect</code> on your own computer.</p>
<p><label>Code from your computer <input name="code" value="${escapeHtml(code)}" autocomplete="off" autocapitalize="characters" spellcheck="false"></label></p>
<button type="submit">Link this computer</button>
</form>`;
}

// GET /link
export async function linkPage(request: Request, env: Env): Promise<Response> {
  const session = await readSession(request, env);
  if (!session) return redirect(signInUrl("/link"));
  const code = new URL(request.url).searchParams.get("code") ?? "";
  return page("Link a computer", linkForm(session.email, code));
}

// POST /link: the origin check keeps another site from linking a computer to this account.
export async function linkSubmit(request: Request, env: Env): Promise<Response> {
  if (request.headers.get("Origin") !== env.RELAY_ORIGIN) return forbiddenPage();
  const session = await readSession(request, env);
  if (!session) return signInExpiredPage("/link");
  let code = "";
  try {
    const value = (await request.formData()).get("code");
    if (typeof value === "string") code = value;
  } catch {
    // An unreadable form is the same as a code that didn't work.
  }
  const result = await env.GATE.get(env.GATE.idFromName("global")).approve(code, session.sub, session.email);
  if (result === "approved") {
    return page(
      "Linked",
      `<h1>Computer linked</h1>\n<p>Linked. Your computer will connect in a few seconds.</p>\n<p><a href="/">Go to the start page</a></p>\n${SIGN_OUT_FORM}`,
    );
  }
  const notice = `\n<p>That code didn&#39;t work. It may have expired; run <code>npm run connect</code> again for a new one.</p>`;
  return page("Link a computer", linkForm(session.email, "", notice), { status: 400 });
}
