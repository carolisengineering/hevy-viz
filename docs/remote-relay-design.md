# Remote relay (MCP from hosted chatbots): design

**Status:** proposed 2026-11-28. Approved 2026-11-28. PR 1 (#30) built the connector-ready server. PR 2 (#31) built the relay and `npm run connect`, and deployed the relay on 2026-12-06. PR 3 (#32) added the user docs. See "As built" for where the build departs from this design.
**Scope:** a project, probably two or three PRs (see "Build order").
Choices are the author's unless marked as the owner's.

## As built (2026-12-06)

The design below is kept as written. These are the places where PR 2 departs from it or adds to it.

**Deploy**
- Live at https://hevy-viz-relay.offhours.workers.dev since 2026-12-06.
- Google accepted the `workers.dev` subdomain as an authorized domain without Search Console verification.

**OAuth and clients**
- Dynamic Client Registration is off: no `/register`, and no 50/day registration counter in `Gate`. Chatbots must use Client ID Metadata Documents; one without CIMD can't connect.
- Fallback copies of metadata documents (a KV write each) are kept only for client IDs starting with `https://claude.ai/`.
- The token endpoint is `/oauth/token`, not `/token`. Scopes are `mcp` (required) and `offline_access`.
- Access tokens last 24 h. Refresh tokens last 30 days, rolling: each refresh moves the expiry to 30 days later.

**Routes the table in section 2 lacks**
- `GET /auth/google/start`, `POST /link`, `POST /connector/unlink` (`npm run connect -- --unlink`), `GET /privacy`, `POST /account/unlink`, `GET` and `POST /account/delete`, `POST /account/signout`, and `/.well-known/oauth-protected-resource/mcp`.
- The privacy text is its own page, `/privacy`, linked from `/`.
- `DELETE /mcp` returns 405.

**Wire protocol**
- Messages are typed JSON: `hello`, `ready`, `request`, `ack`, `response`.
- The forwarded request has no `method` (`/mcp` is POST only). Only `content-type` comes back from the computer.
- `hello` also carries `protocolVersions`, `serverInfo`, `capabilities` and `instructions`. The relay answers it with `ready {email}`.
- The connector acks each request at once. With no ack in 5 s, the relay closes the socket with 1011 and gives the offline reply.
- The connector sends `X-Connector-Instance` at the upgrade: 16 random bytes as lowercase hex, one per run of `npm run connect`, never printed. No version bump: without it, the relay behaves as before.

**Connections and close codes**
- A connect is a replacement only when another socket is open and the two instance IDs differ, or either is missing. A connector coming back with its own instance ID (after sleep or a network switch) is never counted or refused; its stale socket is closed with 1000.
- The replacement cap uses fixed clock hours, so about 20 replacements can fit in 60 minutes across an hour boundary. Only replacements are checked against the cap. Past it, the new socket is accepted and then closed with 4002.
- An outdated connector's version is known only at `hello`. It first evicts the current socket with 4002 (a replacement, counted), then gets 4003.
- A first message that isn't a readable `hello`, or a `hello` the relay can't store, also gets 4003.
- The relay answers the connector's close frame, so Ctrl+C ends at once.
- A 401 at the upgrade before the first `ready`: in a terminal, the connector links again; otherwise it exits 30. After a `ready`, a 401 is treated as 4001 and exits 30.
- The connector token is created when the connector's poll collects the approval, not when the user approves. The old computer is closed with 4001 at that moment.
- When `HEVY_VIZ_RELAY` differs from the saved relay, the computer links again and overwrites the saved link.

**Sign-in, cookies and consent**
- Google sign-in uses PKCE and `prompt=select_account`. The ID token's claims are checked but not its signature: it comes straight from Google's token endpoint over TLS (OIDC Core 3.1.3.7).
- Besides the 1 h session cookie, there is a 10-minute cookie for the Google flow and the OAuth library's consent cookie.
- "Sign out" (`POST /account/signout`) clears the session cookie and returns to `/`. It shows on `/` when signed in and on the link confirmation page.
- The consent page's CSP adds the validated redirect origin to `form-action` *(owner, 2026-12-05)*. Allow is bound to the `sub` the page showed.
- Each account may open the consent page 30 times per clock hour. Past that, the relay answers 429 ("Too many attempts") before any KV write, since each consent page writes to KV.

**Limits and replies**
- Extra sentences for burst, busy and too large.
- The 512 KB response cap counts characters, not bytes. A status outside 200–599 becomes the offline reply.
- Request counters include `initialize` and notifications. Replies the relay writes itself aren't counted.
- Before any `hello`, `initialize` gets built-in defaults.
- When the call to the user's object fails, the Worker answers itself: the offline sentence for `tools/list` and `tools/call`, built-in defaults for `initialize`. It logs one line with the error's name only.

**Storage and logging**
- `Gate` keeps link-start counts keyed by IP address (deleted once the hour is over) and stores device codes only as SHA-256 hashes.
- Delete account also forgets approved link codes that no computer has collected yet. Unlink keeps `sub` and email.
- `UserRelay` also keeps this hour's replacement and consent-page counts.
- Invocation logs are off. The OAuth library's `console.warn` lines are kept *(owner, 2026-12-05)*. The Workers Rate Limiting binding is not used.
- Workers Logs attaches the full request URL, query included, to every log line (checked on the live relay, 2026-12-06). Where a log line can fire, that URL holds nothing secret: token requests carry their values in the body, and an `/authorize` error URL carries only the client ID, redirect URI, PKCE challenge and that attempt's `state`.

**Pages**
- The status reads "Computer connected" or "Computer not connected, last seen N min ago".

**Tests**
- The test package is `@cloudflare/vitest-plugin` (the renamed `@cloudflare/vitest-pool-workers`).

## Why

"People keep their own data and API key on their machine, but they can connect their chatbot to the MCP server (with their own login) to ask questions about their own workouts. And also still make it accessible to Kingdom Keys via local MCP" *(owner, 2026-11-28)*.

Today the MCP server only runs over stdio, so only clients that launch it locally can use it: Claude Code, Claude Desktop, and Kingdom Keys. Hosted chatbots (claude.ai on the web and phone, and others) call MCP servers from their own servers, which can't reach a process on someone's laptop. So the owner can't ask about their training from their phone, and neither can other Hevy Pro lifters who clone the repo (PRODUCT.md: "Later: other Hevy Pro lifters").

The relay is a public service on Cloudflare that passes MCP traffic between a hosted chatbot and the user's own computer. The computer computes every answer from its own `data/hevy.json`, exactly as the stdio server does.

"Put it online for anyone to use, but I'm not planning to direct traffic to it" *(owner)*. So it's open to anyone with a Google account, expects little traffic, and must protect itself *(owner: "include relay protection")*.

## How it works today

- `mcp/server.ts` exports `createServer(file, timeZone, options)`, which returns an `McpServer` with seven tools. `main()` connects it to a `StdioServerTransport`. The data file is reloaded when its mtime changes, so Kingdom Keys' nightly `npm run sync` is picked up without a restart.
- `mcp/tools.ts` holds the six read-only handlers over `src/core`, with no SDK or I/O. `mcp/sync-tool.ts` is `sync_now`: the only code that reads the Hevy key (`scripts/api-key.ts`: environment, then `.env`) or uses the network.
- `.claude/settings.json` makes Claude Code ask before each `sync_now`. Hosted chatbots don't read that file.
- `docs/mcp-server-design.md` lists "Remote hosting, HTTP transport, accounts or multiple users" as a v1 non-goal. This design supersedes that line; add a dated note there pointing here.
- README, "Good to know" → Privacy: "the server runs on your machine and makes network calls only to Hevy, only through `sync_now`." The connector adds a second network peer (the relay), so this text changes.

## Goals

1. A user adds one connector URL in claude.ai, signs in with Google *(owner)*, and asks about their own training from any device. Answers are the same as Claude Code gets from the stdio server.
2. Each user's Hevy data and API key stay on their computer *(owner)*. Only MCP requests and answers pass through the relay.
3. The stdio server keeps working exactly as today for Kingdom Keys, Claude Code and Claude Desktop *(owner)*.
4. One relay, run by the owner, for everyone *(owner picked approach A)*.
5. Runs on Cloudflare's free plan *(owner asked)*, with no way to run up a bill.
6. Adding or changing a tool needs no relay change and no redeploy.

## Non-goals (v1)

- Starting the connector automatically at login (a macOS LaunchAgent or a systemd unit). Users run `npm run connect` in a terminal. Owner sets up Kingdom Keys to run it as a service on their own.
- Hosting the dashboard. The relay serves only MCP traffic and a few small pages.
- Several computers per account at the same time. One computer answers; a new one replaces the old.
- Login methods other than Google.
- Health data. The MCP server doesn't read it today.
- Promoting or listing the relay anywhere.

## Anti-goals (a failure even if it technically works)

- The relay storing or logging questions, answers, workout data, or anything from `data/`.
- The Hevy API key leaving the user's computer.
- One user's chatbot reaching another user's computer.
- Any Cloudflare charge. The account stays on the free plan, where hitting a limit means errors, never a bill.
- A change that alters stdio behavior or anything Kingdom Keys depends on: `npm run sync` exit codes and output, `data/hevy.json`, `npm run mcp`.
- Two computers on one account knocking each other off in a reconnect loop.

## Constraints

Cloudflare free plan, as documented in Nov 2026:

| Limit | Value | What uses it |
|---|---|---|
| Worker requests | 100,000/day; over it, error 1027 until 00:00 UTC | Every HTTP request and WebSocket upgrade, including rejected ones |
| Worker CPU | 10 ms per request | Token checks, routing, forwarding. No parsing of workout data happens in the cloud |
| Worker memory | 128 MB | Small |
| Durable Objects | SQLite-backed only; 100,000 requests/day; 13,000 GB-s/day of running time; 5 GB storage | Forwarded calls; incoming WebSocket messages count 20:1; outgoing are free |
| KV | 100,000 reads, 1,000 writes/day; 1 GB | `workers-oauth-provider` (requires a KV namespace bound as `OAUTH_KV`) |

Consequences:

- **Hibernation is required.** A Durable Object kept awake around the clock uses about 28 hours of the daily 13,000 GB-s. Accept the connector's WebSocket with the hibernation API (`ctx.acceptWebSocket`), so an idle object isn't billed for running time and wakes when a message arrives.
- **Keepalives must be protocol-level pings** (RFC 6455 ping frames). Cloudflare documents that these get automatic pongs, aren't charged, and don't interrupt hibernation. Don't send application-level keepalive messages. Don't rely on `setWebSocketAutoResponse` either; the docs say it isn't charged but don't say it doesn't wake the object.
- **KV writes are the tightest budget.** From the provider's storage schema: about 1 write per client registration, about 1 per authorization, about 2 per code exchange, and about 2 per token refresh (refresh tokens rotate). Keep OAuth state in KV as the provider requires, and put everything else (link codes, counters, connector tokens) in Durable Object SQLite.
- **Open sign-up on `workers.dev` has no firewall.** Someone sending floods of unauthenticated requests can use up the 100,000 daily Worker requests and take the relay offline until 00:00 UTC. That means downtime, never a bill. The owner has no domain *(owner, 2026-11-28)*, so the relay lives on `workers.dev` permanently, and this risk is accepted. The relay URL is in every user's connector setting and token file, so it shouldn't change once people use it.
- Google sign-in with only `openid email` scopes is non-sensitive, so the OAuth consent screen can be published to production without Google's app review. The consent screen needs an app name, a support email and, in practice, a privacy page link (the relay serves one).

## Approaches

### Where answers are computed (owner picked A, 2026-11-28)

- **A. One relay on Cloudflare; each user's computer answers (picked).** Everyone uses the same URL and their own Google login. The user's computer opens an outbound WebSocket to the relay, with no open ports and no Cloudflare account. Costs: the computer must be on with `npm run connect` running, and users trust the owner's relay with their questions and answers in transit.
- **B. Each user runs their own tunnel** (`cloudflared` plus Cloudflare Access). Nothing central, but each user needs a Cloudflare account and a domain, and Access's fit with chatbot OAuth sign-in was unverified.
- **C. Each user deploys their own copy of the relay.** No trust in the owner, but much harder setup.
- (Rejected earlier: hosting users' data in the cloud. It breaks goal 2.)

### Login (owner picked Google, 2026-11-28)

Google over GitHub or an email magic link. A magic link would need an email-sending service.

### What the relay understands *(author's call)*

1. **Relay knows the tools** (it would define them and forward only tool calls). Each tool change needs a relay redeploy, which breaks goal 6.
2. **HTTP tunnel (picked).** The relay forwards each `/mcp` HTTP request, with method, a short list of headers, and body, to the computer. The computer feeds it to the MCP SDK's Streamable HTTP server transport around the existing `createServer`, and the relay passes the response back. The relay never parses tool calls. The single exception is the offline and over-limit replies (section 7), which need only the JSON-RPC `method` and `id`.

### How a computer is linked *(author's call)*

- **Browser redirect to a localhost port.** Smooth on a laptop, but it fails on a headless machine, and Kingdom Keys is one.
- **Device code (picked)**, like `gh auth login`. The connector prints a short code and a URL, and the user approves on any device. This works on a headless server.

## Design

### 1. Parts

| Part | Where | What it does |
|---|---|---|
| Relay Worker | `relay/` (own `package.json` and `wrangler.jsonc`, so the app's dependencies stay unchanged) | OAuth for chatbots, Google sign-in, device linking, the `/mcp` endpoint, the connector WebSocket, small pages |
| `UserRelay` Durable Object | `relay/` | One per Google account, named by Google's `sub`. Holds the WebSocket to the user's computer, the connector token hash, counters, the cached tool list |
| `Gate` Durable Object | `relay/` | One global instance: pending device codes and global counters (client registrations per day, link attempts) |
| Connector | `mcp/connect.ts`, `npm run connect` | Links the computer, keeps the WebSocket open, answers forwarded requests with `createServer` |
| stdio server | `mcp/server.ts` | Unchanged behavior. `createServer` may be refactored so the connector can reuse it, but its tools, output and `npm run mcp` stay the same |

Relay URL: the connector defaults to the owner's deployed URL as a constant. `HEVY_VIZ_RELAY` overrides it, for testing or for someone running their own relay.

### 2. Routes

| Route | Auth | Purpose |
|---|---|---|
| `POST /mcp` | OAuth access token (from the provider) | The MCP endpoint chatbots call |
| `GET /mcp`, `DELETE /mcp` | same | `GET` returns 405 (no server-to-client stream, see section 5); `DELETE` returns 405 or 204 (stateless) |
| `/authorize`, `/token`, `/register`, `/.well-known/*` | n/a | `workers-oauth-provider` |
| `/auth/google/callback` | n/a | Google sign-in return |
| `POST /link/start`, `POST /link/poll` | none (rate-limited) | Device linking, called by the connector |
| `GET /link` | Google session | The page where the user enters the code |
| `GET /connector` (WebSocket upgrade) | connector token | The computer's connection |
| `GET /` | optional Google session | What this is, setup steps, the privacy text; signed in: connection status, "Unlink computer", "Delete account" |

### 3. Identity

- A user is a Google account, identified by the ID token's `sub`. Store `sub` and `email`. The email is only shown back on the account page and in `npm run connect` output.
- The relay's own short-lived session cookie (signed, HttpOnly, SameSite=Lax) covers the gap between Google sign-in and `/link` or `/authorize` consent. No other cookies.
- Durable Object addressing: `idFromName(sub)`. The routing ID always comes from a verified token (OAuth props or a verified connector token), never from anything the client names.

### 4. Linking a computer (device code)

```
$ npm run connect
To link this computer, open https://<relay>/link and enter: WDJB-MJHT
Waiting… (the code expires in 10 minutes)
✓ Linked to sam@example.com
✓ Connected. Claude can now reach your training data.
  Leave this running. Ctrl+C to disconnect.
```

1. The connector calls `POST /link/start`. The `Gate` stores `{device_code, user_code, expires}` and returns both codes plus the URL.
2. The user opens `/link` on any device, signs in with Google, enters the code, and confirms ("Link a computer to sam@example.com?").
3. The `Gate` marks the code approved for that `sub`. `UserRelay(sub)` creates a connector token and stores only its SHA-256 hash, replacing any earlier one.
4. The connector polls `POST /link/poll` (every 5 s, as the device-flow RFC suggests) and receives the token once.
5. The connector saves it to `data/relay-token.json` (mode 0600; `data/` is already git-ignored) as `{relay, token, email}`.

Token format: `<DO id hex>.<32 random bytes, base64url>`. The Worker routes on the prefix without a lookup, and the object checks the hash. A forged prefix just reaches an object whose hash doesn't match.

Each account has one connector token, so only one computer can be linked at a time. Linking another computer replaces the token. If the old computer is connected, it is closed with 4001 ("unlinked"). It can't get back in without someone approving a new code, so two supervised connectors can never fight over an account. `npm run connect -- --unlink` tells the relay to drop the token and then deletes the local file.

### 5. The connection and forwarding

**Connector side**

- Opens `wss://<relay>/connector` with `Authorization: Bearer <token>`.
- Sends protocol pings about every 30 s. Node 22's built-in `WebSocket` can't send pings, so use the `ws` package.
- Reconnects with backoff (1 s growing to 60 s, with jitter), except after the close codes below.
- On connect it sends `hello {version, tools}`, where `tools` is the `tools/list` result from its own `createServer`. The relay caches it in the object.
- For each forwarded request, it runs the request through the MCP SDK's Streamable HTTP server transport in **stateless, JSON-response mode**: no session IDs and no SSE. Every tool is a single request and response, so no session state is needed, and a connector restart loses nothing.
- It prints connection status lines to stdout, never request or answer contents.

**Relay side, per `/mcp` request**

1. The provider validates the access token. Unauthenticated requests are refused in the Worker before any Durable Object is touched.
2. The Worker passes the request to `UserRelay(sub)`.
3. The object checks the limits (section 7).
4. It forwards `{id, method, headers, body}` over the socket. Headers forwarded: `content-type`, `accept`, `mcp-protocol-version`. `Authorization` is never forwarded.
5. It waits for `{id, status, headers, body}` and returns it.

Timeout: 150 s. `sync_now` can legitimately take a while (Hevy rate-limit retries wait up to 60 s each), and other tools reply in well under a second. On timeout, reply as "offline" (section 7).

**Close codes the connector understands**

| Code | Meaning | Connector does |
|---|---|---|
| 4001 | Token revoked or unknown | Deletes nothing, prints "This computer was unlinked. Run `npm run connect` to link it again," exits |
| 4002 | The same token connected again from elsewhere; the newest connection wins | Prints "This computer's link was used from another connection; this one stopped," exits without reconnecting |
| 4003 | Connector version too old (from `hello`) | Prints "Update hevy-viz (git pull) and try again," exits |
| other | Network trouble or a relay restart | Reconnects with backoff |

**Newest connection wins** *(author's call)*. A laptop waking from sleep reconnects while the relay may still hold its dead socket, so a new socket with a valid token always replaces the old one, and the old one gets 4002. Normally the old socket is already dead and never sees the code. 4002 reaches a live connector only when a token file was copied to a second machine. To keep two such connectors under a service manager from looping, the relay refuses new sockets with 4002 for the rest of the hour once an account has been replaced 10 times in an hour.

**Connector exit codes are a contract**, like `npm run sync`'s, so a service manager (Kingdom Keys) can be told not to restart on them: 0 for Ctrl+C or `--unlink`, 30 for unlinked (4001), 31 for replaced (4002), 32 for an outdated version (4003), 1 for anything else. Document them in the README with "don't restart on 30–32" (for systemd, `RestartPreventExitStatus=30 31 32`).

**Relay URL precedence:** `HEVY_VIZ_RELAY`, then the `relay` saved in `data/relay-token.json`, then the built-in default. A linked computer keeps talking to the relay it linked with even if the default changes.

### 6. Time zone, data file, key, approval

- The connector reads `HEVY_VIZ_TZ`, `HEVY_VIZ_DATA` and `.env` exactly as the stdio server does, and calls `createServer` with the same options. Answers match the stdio server's.
- `sync_now` runs on the user's computer with their key. Whether the user is asked before it runs depends on the chatbot's own tool-approval setting. The README says so.
- The connector and a stdio server (or a Kingdom Keys `npm run sync`) can run at once. Writes are atomic renames and readers reload on mtime, as today.

### 7. Protection and replies the relay writes itself

| Check | Where | Limit *(author's call; tune freely)* | Reply |
|---|---|---|---|
| Valid access token | Worker | n/a | 401 with `WWW-Authenticate` (provider default) |
| Calls per user per day | `UserRelay` SQLite | 500 forwarded requests, reset 00:00 UTC | Tool error, see below |
| Burst | `UserRelay` | 30/minute | Tool error |
| Requests in flight per user | `UserRelay` | 4 | Tool error |
| Request body size | Worker | 64 KB | 413 |
| Response size from connector | `UserRelay` | 512 KB (the largest real answer, 40 workouts, is far smaller) | Tool error |
| Client registrations | `Gate` via `clientRegistrationCallback` | 50/day globally | Registration refused |
| Link starts | `Gate` | 20/hour per IP (`CF-Connecting-IP`) and 200/day globally | 429 |
| Connector upgrades | Worker, then `UserRelay` | Token must verify; one live socket per account, newest wins (section 5) | 401 for a bad token; the old socket closes with 4002 |

Client registration: enable Client ID Metadata Documents (`clientIdMetadataDocumentEnabled: true` plus the `global_fetch_strictly_public` compatibility flag). The MCP 2026-07-28 spec prefers CIMD over Dynamic Client Registration. Also enable DCR, with `disallowPublicClientRegistration` off only if a chatbot needs it, behind the callback limit above. **Builder: confirm which method claude.ai uses today** (the support article URL I tried returned 404) and turn off DCR if it isn't needed.

Token lifetimes: pick access and refresh lifetimes that keep KV writes under about 10 per active user per day. For example, a 24 h access token means about one refresh (2 writes) per day of use. Leave headroom for linking and sign-ins under 1,000 writes/day.

**Replies when the computer can't answer.** These are the only places the relay reads the JSON-RPC body:

| Request | Computer connected | Computer offline, or over a limit |
|---|---|---|
| `initialize` | forwarded | Relay answers itself: protocol version and server info, from the cached `hello` |
| `tools/list` | forwarded | Relay answers from the cached tool list; if none is cached (the account never connected), a JSON-RPC error: "Link your computer first: run `npm run connect` in hevy-viz." |
| `tools/call` | forwarded | A `CallToolResult` with `isError: true` and one sentence Claude can relay: "Your hevy-viz computer isn't connected. Start `npm run connect` on it, and keep it awake." Or: "You've reached today's limit of 500 requests; it resets at midnight UTC." |
| notifications | forwarded (202) | 202, dropped |
| anything else | forwarded | JSON-RPC error with the same sentence |

This lets a chatbot add the connector and list its tools while the computer sleeps, and then explain the problem at the moment of a question instead of failing the whole connector.

### 8. What the relay keeps

Per user, in `UserRelay` SQLite: `sub`, `email`, connector token hash, linked-at, last-connected-at, today's counters, and the cached `hello` (tool definitions and version, which aren't personal data). In KV: the provider's grants and token hashes. In `Gate`: pending link codes (deleted on use or expiry) and counters.

It never stores or logs request or response bodies, tool arguments, or results. Don't `console.log` them. Leave Workers Logs on for errors only, with messages that name the route and status, not content.

"Delete account" calls the provider's grant revocation for that `sub`, closes the socket with 4001, and runs `ctx.storage.deleteAll()`.

The root page's privacy text says, in plain words: what passes through (each question's tool call and its answer, in transit only), what is stored (the list above), that the Hevy key and data file never leave the computer, and that the chatbot company receives the answers as it does with any connector.

### 9. Pages

Keep them minimal and server-rendered, with no framework, styled with the Training Notebook palette tokens from DESIGN.md if that's cheap, otherwise plain. The `/` page covers: what the relay is, the four setup steps (clone, sync, connect, add the connector URL), the privacy text, and when signed in, the status ("Computer connected, last seen 2 min ago"), "Unlink computer" and "Delete account". The `/link` page has the code field and the confirmation. The `/authorize` consent page says "Let <client name> use hevy-viz as sam@example.com?".

### 10. Deploy and setup (owner, once)

Document this in `relay/README.md`:

1. Google Cloud console: create an OAuth client (web application), redirect URI `https://<relay>/auth/google/callback`, scopes `openid email`, and publish the consent screen to production.
2. `wrangler kv namespace create OAUTH_KV`.
3. Secrets: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `COOKIE_SECRET`.
4. `npx wrangler deploy` from `relay/`. Keep the account on the free plan.
5. Put the deployed URL in the connector's default constant. Pick the Worker name with care: it becomes the permanent URL.

### 11. Docs to update

- README: a section "Use it from claude.ai (or your phone)" with the user steps, the "computer must be awake" caveat, approval of `sync_now` in hosted chatbots, and a revised Privacy bullet. Also architecture lines for `mcp/connect.ts` and `relay/`.
- `docs/mcp-server-design.md`: a dated note on the remote-hosting non-goal pointing here.
- `mcp/server.ts` header comment: if `createServer` gains a non-stdio caller, say so.
- PRODUCT.md "Operating Context": one line on the relay.

## Build order (suggested)

1. **Connector-ready server:** refactor so `createServer` can sit behind a Streamable HTTP transport in stateless JSON mode. Test it locally with `npm run mcp:http` (development only) against Claude Code's HTTP transport. No relay yet.
2. **Relay plus connector:** the Worker, both Durable Objects, Google sign-in, linking, forwarding, protection, and pages.
3. **Docs**, and a manual end-to-end run from claude.ai on web and phone.

## Testing

- Connector: forwarding against a fake socket (request in, response out); close codes 4001, 4002 and 4003; backoff; token file permissions; the output never contains bodies or the key.
- Relay: `@cloudflare/vitest-pool-workers` for the Durable Objects. Cover: routing only by verified `sub`; replacing a second socket; every limit in section 7; the offline replies for `initialize`, `tools/list` and `tools/call`; size caps; a forged token prefix being refused; delete account.
- stdio: the existing `mcp/*.test.ts` pass unchanged; `npm run mcp` behaves the same.
- Manual: claude.ai web and mobile, computer on and asleep, and a `sync_now` from the phone.

## Left to the builder

- The exact SDK classes for the stateless Streamable HTTP transport (the SDK has Node and web-standard variants), and how the connector feeds it a forwarded request.
- How claude.ai registers as a client (CIMD or DCR), and anything else it requires of the OAuth server. Verify against Anthropic's current connector docs.
- Whether the Workers Rate Limiting binding is available on the free plan. If it is, it can replace the per-IP counter in `Gate` for link starts (it is per-location and approximate, which is fine there).
- Cloudflare's maximum WebSocket message size, and whether the response cap needs chunking (it shouldn't at 512 KB).
- What Google's consent screen needs for a `<name>.workers.dev` host (`workers.dev` is on the Public Suffix List). Check whether it can be listed as an authorized domain, and whether that needs Search Console verification.
- Exact limit numbers, page copy, and the connector's output wording, keeping to the American-spelling rule.
