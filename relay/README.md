# hevy-viz relay

The relay lets a hosted chatbot (claude.ai on the web or a phone) use the hevy-viz MCP server on your computer. It is a Cloudflare Worker. A chatbot signs in to it with OAuth, and your computer keeps a WebSocket open to it with `npm run connect`. The relay forwards each MCP request to your computer and returns the answer. It keeps no training data. Your computer still computes every answer, and the request content passes through without being stored.

The live relay is at **https://hevy-viz-relay.offhours.workers.dev**. The design is in [`docs/remote-relay-design.md`](../docs/remote-relay-design.md).

This file is for whoever deploys the relay. People who only use it need the main README.

## Layout

- `src/index.ts`: the Worker entry and its routes, wrapped by `@cloudflare/workers-oauth-provider`.
- `src/user-relay.ts`: the `UserRelay` Durable Object, one per Google account. It holds the computer's socket, the connector token hash and the limits.
- `src/gate.ts`: the `Gate` Durable Object. It handles device-code linking and the link-start counters.
- `src/auth.ts` and `src/google.ts`: Google sign-in and the consent page.
- `src/link.ts`, `src/account.ts` and `src/pages.ts`: the web pages.
- `test/`: tests that run inside the Workers runtime with `@cloudflare/vitest-plugin`.

## Develop

```
cd relay
npm install
npm test          # the Workers-runtime tests
npm run check     # type check
npm run dev       # wrangler dev, on a local copy of storage
```

`npm run dev` needs a `relay/.dev.vars` file with test values for the secrets and a local origin. The file is gitignored. For example:

```
GOOGLE_CLIENT_ID=test-client-id
GOOGLE_CLIENT_SECRET=test-client-secret
COOKIE_SECRET=any-test-value-of-at-least-32-characters
RELAY_ORIGIN=http://localhost:8787
```

When `wrangler dev` asks whether to use the remote resource, answer **No**. Local development should never touch the live relay's data.

## Deploy (once, by the owner)

These are the steps that set up the live relay on 2026-12-06. They work for your own copy too: change the names and URLs.

1. **Pick the Worker name.** Set it as `name` in `wrangler.jsonc`. The URL becomes `https://<name>.<account-subdomain>.workers.dev`, and that URL is permanent: it is saved in every chatbot's connector setting and every linked computer's token file. The live relay uses `hevy-viz-relay` on the `offhours` subdomain. Find your account's subdomain in the Cloudflare dashboard under **Workers & Pages**.

2. **Set the relay's address.** Put the full URL in `vars.RELAY_ORIGIN` in `wrangler.jsonc` and in `DEFAULT_RELAY` in `mcp/relay-link.ts`. `RELAY_ORIGIN` must match the address exactly. The OAuth library answers only for its own origin. With a wrong origin, the protected-resource metadata returns 404, and the 401 from `/mcp` leaves out its `resource_metadata` link.

3. **Sign wrangler in** to the right Cloudflare account: `npx wrangler login`, then check with `npx wrangler whoami`. If the browser is signed in to another Cloudflare account, `wrangler login` approves that one. Sign out of it in the browser first.

4. **Create the key-value store** for OAuth grants and tokens:
   ```
   npx wrangler kv namespace create OAUTH_KV
   ```
   Put the printed `id` in `kv_namespaces` in `wrangler.jsonc`. The ID is not secret.

5. **Google Cloud console.** Create a project, then in **Google Auth Platform**:
   - App name `hevy-viz relay`, a support email and a contact email. Audience **External**.
   - Branding: home page `<relay>/`, privacy policy `<relay>/privacy`, and authorized domain `<account-subdomain>.workers.dev`.
   - Data access: only `openid` and `.../auth/userinfo.email`. Both are non-sensitive, so no Google review is needed.
   - Clients: a **Web application** client with the redirect URI `<relay>/auth/google/callback`.
   - Audience: **Publish app**, so it is **In production**.

   What we found: the console accepted `offhours.workers.dev` as an authorized domain without asking for Search Console verification. Brand verification is optional with these scopes. Without it, anyone can still sign in, and Google's screen may show the relay's address instead of the app name.

6. **Deploy:**
   ```
   npm run deploy
   ```
   The first deploy creates the Worker and both Durable Objects (SQLite-backed, migration `v1`). Check that the URL it prints matches `RELAY_ORIGIN`.

7. **Set the secrets.** Run these in your own terminal so the values are never pasted anywhere else. Each one redeploys the Worker.
   ```
   npx wrangler secret put GOOGLE_CLIENT_ID
   npx wrangler secret put GOOGLE_CLIENT_SECRET
   openssl rand -base64 48 | npx wrangler secret put COOKIE_SECRET
   ```
   `COOKIE_SECRET` signs the web pages' cookies. Changing it signs everyone out of the pages. Linked computers and chatbot connections keep working.

8. **Stay on the free plan.** In the dashboard, **Workers & Pages → Plans** should say **Workers Free**. The relay uses only free features. Past a daily free limit, requests fail until the next UTC day, and nothing is billed.

## Check a deploy

These requests need no sign-in:

```
RELAY=https://hevy-viz-relay.offhours.workers.dev
curl -s $RELAY/.well-known/oauth-authorization-server
curl -si -X POST $RELAY/mcp
curl -s $RELAY/.well-known/oauth-protected-resource/mcp
```

- **Authorization server metadata:** it shows `"client_id_metadata_document_supported":true` and `"none"` in `token_endpoint_auth_methods_supported`, and has no `registration_endpoint`.
- **`POST /mcp`:** it answers `401` with `WWW-Authenticate: Bearer … resource_metadata="<relay>/.well-known/oauth-protected-resource/mcp"`.
- **Protected-resource metadata:** it names `<relay>/mcp` as the resource and the relay as its authorization server.

Then run an end-to-end check:

1. Run `npm run connect` from the repository root and link the computer.
2. Run `claude mcp add --transport http hevy-viz-remote <relay>/mcp`, then authenticate through `/mcp` in Claude Code.
3. Ask a question that names `hevy-viz-remote`. The answer should match the local server's.
4. Stop the connector and ask again. Claude should relay the offline sentence.
