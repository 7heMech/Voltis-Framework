# Not here yet

What you may look for in Voltis's authentication that is not built yet, and what to do in the meantime.

---

## Rate limiting, and locking an account

Nothing limits how often someone can try to sign in, ask for a reset link or a magic link, or ask for a code, and an account is never locked after repeated failures. Auth holds one address to one email of a kind per `resendAfter`, but nothing holds back many addresses, many sign-ups or repeated sign-in attempts.

**Today:** put a robot check, such as Cloudflare Turnstile, on the public forms, and react to repeated failures with `SignInFailedEvent` ([Recipes](./recipes.md#a-robot-check-on-the-public-forms)).

## Signing in with API tokens

A signed-in user is kept in a session, behind a cookie, so only a browser on your app's own site can sign in. A mobile app, or another server, has no way to sign in with a token yet.

**Today:** serve the front end from the app itself, which signs in through the session. Keep a route another program calls outside the web group ([Protecting routes — A route a script calls](./protecting-routes.md#a-route-a-script-calls)).

## Roles, policies and guards

There is no built-in way to say what a signed-in user may do: no roles, no permissions, no policies or guards that check them.

**Today:** keep such a route behind a middleware of your own that reads a column of your users table, as the example app's admin routes do ([Protecting routes — An admin-only route](./protecting-routes.md#an-admin-only-route)), and write the rule for signing in as another user the same way.

## Two-factor sign-in and passkeys

A sign-in takes an address and a password, or a magic link, and nothing more.

**Today:** ask for the password again before a sensitive action, with `Passwords.verify()` ([Passwords](./passwords.md#setting-or-checking-a-password-from-your-own-code)).

## Signing in with Google, Microsoft and others

There is no sign-in through another provider's account.

**Today:** magic links let a person sign in without a password, to an account whose address is verified ([Magic links](./magic-links.md)).

## "Remember me", and a limit on a user's sessions

There is no "remember me" choice at sign-in, and nothing limits how many sessions one user can have at a time.

**Today:** every sign-in already lasts as long as the session's settings allow: its cookie carries an expiry, so it outlives the browser being closed, and a new app keeps a user signed in for up to 30 days, as long as they come back within 7 ([Session configuration](../session/configuration.md)). On a shared computer, the person signs out. Your code can list a user's sessions, and revoke them, with `SessionManager` ([Managing sessions](../session/managing-sessions.md)).

## A front end on another subdomain or another site

A request that would change something is refused unless it comes from your app's own origin, so a front end at `app.example.com` talking to a server at `api.example.com` cannot sign in or post.

**Today:** serve the front end from the app itself, on the same origin as its server ([The browser client](../frontend/client.md)).

## Testing helpers

There is no helper that signs a user in for a test, or checks what auth did.

**Today:** keep auth at the edge of your code, test listeners by building their events, and drive whole flows through a booted app ([Testing](./testing.md)). The testing tools planned for apps are listed on [Testing your app](../testing/index.md).

---

## Related

- [Authentication](./index.md) — what the module does today.
- [Security](./security.md) — the risks auth accepts until these exist.
- [Recipes](./recipes.md) — what an app can build on what ships.
- [Not here yet, for the front end](../frontend/not-here-yet.md) — what the front end does not have yet.
