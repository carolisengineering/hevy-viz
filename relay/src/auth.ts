import { AuthorizationError, CimdFetchError } from "@cloudflare/workers-oauth-provider";
import {
  cookieHeader,
  GOOGLE_COOKIE,
  readCookie,
  readSession,
  SESSION_COOKIE,
  signValue,
  verifyValue,
} from "./cookies.ts";
import type { Env, Props } from "./env.ts";
import { exchangeGoogleCode, googleAuthUrl, pkcePair } from "./google.ts";
import { escapeHtml, page, signInExpiredPage } from "./pages.ts";
import { toBase64Url } from "./token.ts";

const GOOGLE_FLOW_MS = 600_000;
const SESSION_MS = 3_600_000;

// What the relay remembers between sending the browser to Google and its return.
interface GoogleFlow {
  state: string;
  nonce: string;
  verifier: string;
  next: string;
  exp: number;
}

const random = () => toBase64Url(crypto.getRandomValues(new Uint8Array(32)));

const LOCAL_ORIGIN = "https://relay.invalid";

// A path on this site to return to after sign-in; anything else becomes "/".
export function safeNext(next: string | null): string {
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return "/";
  // Browsers drop tabs and newlines from URLs, so "/\t/evil.example" would become "//evil.example".
  for (let i = 0; i < next.length; i++) {
    const code = next.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return "/";
  }
  try {
    if (new URL(next, LOCAL_ORIGIN).origin !== LOCAL_ORIGIN) return "/";
  } catch {
    return "/";
  }
  return next;
}

export function redirect(location: string, headers: HeadersInit = {}, status = 302): Response {
  const result = new Headers(headers);
  result.set("Location", location);
  result.set("Cache-Control", "no-store");
  return new Response(null, { status, headers: result });
}

const clearCookie = (name: string) => cookieHeader(name, "", 0);

export function signInUrl(next: string): string {
  return `/auth/google/start?next=${encodeURIComponent(next)}`;
}

// GET /auth/google/start
export async function googleStart(request: Request, env: Env): Promise<Response> {
  const next = safeNext(new URL(request.url).searchParams.get("next"));
  const { verifier, challenge } = await pkcePair();
  const flow: GoogleFlow = { state: random(), nonce: random(), verifier, next, exp: Date.now() + GOOGLE_FLOW_MS };
  const cookie = cookieHeader(GOOGLE_COOKIE, await signValue(flow, env.COOKIE_SECRET), GOOGLE_FLOW_MS / 1000);
  return redirect(googleAuthUrl(env, flow.state, flow.nonce, challenge), { "Set-Cookie": cookie });
}

// The Google cookie, if it verifies and has the right shape. The session
// cookie is signed with the same secret, so the signature alone isn't enough.
async function readGoogleFlow(request: Request, env: Env): Promise<GoogleFlow | null> {
  const value = readCookie(request, GOOGLE_COOKIE);
  if (!value) return null;
  const flow = await verifyValue<Partial<GoogleFlow>>(value, env.COOKIE_SECRET);
  if (!flow) return null;
  const { state, nonce, verifier, next } = flow;
  if (typeof state !== "string" || typeof nonce !== "string" || typeof verifier !== "string") return null;
  if (typeof next !== "string" || state === "" || nonce === "" || verifier === "") return null;
  return flow as GoogleFlow;
}

function signInFailed(next: string): Response {
  const body = `<h1>Sign-in didn't work. Try again.</h1>
<p><a href="${escapeHtml(signInUrl(next))}">Try again</a></p>`;
  return page("Sign-in didn't work", body, { status: 400, headers: { "Set-Cookie": clearCookie(GOOGLE_COOKIE) } });
}

// GET /auth/google/callback
export async function googleCallback(request: Request, env: Env, fetchFn: typeof fetch = fetch): Promise<Response> {
  const params = new URL(request.url).searchParams;
  const flow = await readGoogleFlow(request, env);
  if (!flow) return signInFailed("/");
  const next = safeNext(flow.next);
  const state = params.get("state");
  const code = params.get("code");
  if (state !== flow.state || !code || params.has("error")) return signInFailed(next);

  const user = await exchangeGoogleCode(env, code, flow.verifier, flow.nonce, fetchFn);
  if (!user) return signInFailed(next);

  const session = await signValue({ ...user, exp: Date.now() + SESSION_MS }, env.COOKIE_SECRET);
  const headers = new Headers();
  headers.append("Set-Cookie", cookieHeader(SESSION_COOKIE, session, SESSION_MS / 1000));
  headers.append("Set-Cookie", clearCookie(GOOGLE_COOKIE));
  return redirect(next, headers);
}

function consentPage(
  details: { clientName: string; clientDomain?: string; redirectHost: string; redirectIsLoopback: boolean },
  session: { sub: string; email: string },
  handle: string,
): string {
  const name = escapeHtml(details.clientName);
  const origin = details.clientDomain
    ? `Published by ${escapeHtml(details.clientDomain)}.`
    : "This app registered itself; its name is not verified.";
  const loopback = details.redirectIsLoopback
    ? "\n<p><strong>This sends access to an app on your computer. Continue only if you just started signing in from it.</strong></p>"
    : "";
  return `<h1>Let ${name} use hevy-viz as ${escapeHtml(session.email)}?</h1>
<p>${origin}</p>
<p>Access will be sent to ${escapeHtml(details.redirectHost)}.</p>${loopback}
<form method="post" action="/authorize">
<input type="hidden" name="handle" value="${escapeHtml(handle)}">
<input type="hidden" name="sub" value="${escapeHtml(session.sub)}">
<button type="submit" name="decision" value="approve">Allow</button>
<button type="submit" name="decision" value="deny">Deny</button>
</form>`;
}

function errorPage(status: number, message: string): Response {
  const body = `<h1>This app can't connect right now</h1>
<p>${escapeHtml(message)}</p>
<p>Start connecting again from your chatbot.</p>`;
  return page("Can't connect", body, { status });
}

function tooManyAttemptsPage(): Response {
  return page("Too many attempts", `<h1>Too many attempts</h1>\n<p>Try again in an hour.</p>`, { status: 429 });
}

function switchedAccountsPage(): Response {
  const body = `<h1>This app can't connect right now</h1>
<p>You switched Google accounts. Start connecting again from your chatbot.</p>`;
  return page("Can't connect", body, { status: 400 });
}

// The library's error table (docs/consent-page.md): redirect only when the
// library says the client and its redirect URI are validated; otherwise show
// the error here. Anything else is a bug or an outage, so it surfaces as a 500.
function authorizeError(error: unknown): Response {
  if (error instanceof AuthorizationError && error.redirectTo) return redirect(error.redirectTo);
  if (error instanceof AuthorizationError) return errorPage(400, error.description);
  if (error instanceof CimdFetchError) return errorPage(400, "This app could not be verified.");
  throw error;
}

// The origin a redirect URI belongs to, for the consent page's form-action.
function redirectOrigin(redirectUri: string): string[] {
  try {
    const { origin } = new URL(redirectUri);
    return /^https?:\/\/[^\s;,']+$/.test(origin) ? [origin] : [];
  } catch {
    return [];
  }
}

// GET and POST /authorize: sign in with the relay's own session first, then consent.
export async function authorize(request: Request, env: Env, now: number = Date.now()): Promise<Response> {
  const session = await readSession(request, env);
  const oauth = env.OAUTH_PROVIDER;

  if (request.method === "GET") {
    const url = new URL(request.url);
    if (!session) return redirect(signInUrl(`${url.pathname}${url.search}`));
    // Each consent page costs a KV write, so each account gets a few per hour,
    // checked before the library touches KV at all.
    const relay = env.USER_RELAY.get(env.USER_RELAY.idFromName(session.sub));
    if (!(await relay.consentAllowed(now))) return tooManyAttemptsPage();
    try {
      const authRequest = await oauth.parseAuthRequest(request);
      // describeConsent first: a failed client lookup then leaves nothing in KV.
      const details = await oauth.describeConsent(authRequest);
      const consent = await oauth.beginConsent(authRequest);
      return page("Allow access", consentPage(details, session, consent.handle), {
        headers: consent.headers,
        formAction: redirectOrigin(details.redirectUri),
      });
    } catch (error) {
      return authorizeError(error);
    }
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return errorPage(400, "The form was incomplete.");
  }
  const handle = form.get("handle");
  if (typeof handle !== "string") return errorPage(400, "The form was incomplete.");
  try {
    if (form.get("decision") !== "approve") {
      const denied = await oauth.denyConsent(request, handle);
      return new Response(null, { status: 302, headers: denied.headers });
    }
    if (!session) return signInExpiredPage();
    // The page named the account signed in when it was shown. If that has
    // changed since, refuse before the handle is used up. Deny needs no check:
    // it grants nothing to anyone.
    if (form.get("sub") !== session.sub) return switchedAccountsPage();
    const approved = await oauth.approveConsent(request, handle);
    const props: Props = { sub: session.sub, email: session.email };
    const { redirectTo } = await oauth.completeAuthorization({
      request: approved.request,
      userId: session.sub,
      metadata: {},
      scope: approved.request.scope,
      props,
    });
    approved.headers.set("Location", redirectTo);
    return new Response(null, { status: 302, headers: approved.headers });
  } catch (error) {
    return authorizeError(error);
  }
}
