# Security

What auth guarantees, what stays your app's to do, and the risks it accepts for now, each stated plainly. Every guarantee below is held by the framework's own tests.

[Staying secure](../security/staying-secure.md) gathers the practices for a whole Voltis app in one list.

---

## What auth does

### Secrets

- **A password, a password hash, a link's token and a link itself are never written** to a log record, an error's message, an event, a queue row, the mail history or a session. The one place a link is written is the `log` mailer's record of an email, which is for development.
- **A link's token and a verification code are stored only as a hash.** A token is 32 random bytes; the plain token exists in the email and in the address its link opens, and nowhere else.
- **Secrets are hidden in the addresses the framework logs.** Wherever it writes a request's address into a log, the value of a query parameter whose name holds `token`, `password`, `secret` or `signature` is hidden.
- **`context.user` never holds the password hash or the sessions-invalidated stamp.** The hash is not even read when the user is loaded.
- **A queued auth email carries the kind of email and the user's id,** and never a token, a code or a link: the queue worker makes them as it sends the mail.
- **A password is never flashed back to a form, and never trimmed,** by default: a field whose name holds `password` or `token` is left out of the input a redirected form gets back ([Flash data and redirects](../session/flash-data-and-redirects.md)).

### Signing in

- **A failed sign-in has one message and one cost.** An unknown address, a wrong password, an account with no password and a hash that cannot be read answer the same, and each runs exactly one password check.
- **Every change of the session's user gives it a new id and a new CSRF token,** signing in as another user and stopping included. Signing in over another user's session starts from an empty session.
- **A session works only while the stamp it was made under is still its user's.** A password reset, a password change or a change of address that signs the user out elsewhere replaces the stamp in the same statement, and every request compares it.
- **A session whose user is gone is signed out at its next request,** so a deleted or retired user's sessions stop working even when revoking them failed.
- **A sign-out deletes its session's row,** whatever another request of the same session did meanwhile.
- **Nothing is trusted because of where it is stored.** The stamp a session holds, who someone is signed in as, a `next` path and a queued email's data are each checked when they are read, and a value that is present but not valid is removed and logged, never read as "none" in a way that grants more.

### Requests from other sites

Every route in the web group refuses a request that would change something unless it came from one of your app's own pages, with the session's CSRF token ([CSRF protection](../session/csrf.md)). A route that changes something is never a `GET`, so a link, an image or a redirect on another site cannot change anything.

### Users

- **Auth's own columns never come from input.** `Auth.createUser()` refuses `id`, `passwordHash`, `emailVerifiedAt` and `sessionsInvalidatedStamp`, and any key that is not a column of the table, before any SQL.
- **Every value in a statement is bound,** and the table names in `config/auth.ts` are checked as identifiers at boot.

### Redirects

- **A redirect target is a path inside the app.** The pages in `config/auth.ts` are checked at boot, and `next` is checked when it is written into an address and again when it is read: it starts with exactly one `/`, holds no backslash and no control character, and is at most 2,048 bytes. Nothing is ever built from the request's `Host` header.

### Links

- **A link works once,** by one statement that also checks its expiry, by the database's clock.
- **No link does anything by being opened.** Each opens a page, and the page posts the token.
- **A link is bound to the address it was sent to,** and stops working when the account's address changes.
- **A request for a reset link or a magic link gets the same answer for every address,** when the send fails too, and for a magic link when the address is not verified.
- **A magic link signs in a user whose address is verified, and changes nothing else.**
- **A first-password link is sent only by your app's own code, and only for an account that has no password,** so a link that sets a password can never be sent for an account someone is already using.

### The verification code

- **A code is typed in by the signed-in user of the account it was sent for,** so verifying needs the account's session and the mailbox together.
- **A code works once, for fifteen minutes, and five wrong tries.** Tries made at the same moment take turns, so they cannot pass five between them.
- **A code is eight characters from an alphabet with no look-alikes,** and a new one is not sent within the gap, which together keep guessing out of reach.

### Signing in as another user

- **The session stays the impersonator's,** so whatever goes wrong leaves them in their own account, never in the other user's.
- **It is refused unless your app's rule answers exactly `true`,** and the rule is asked again on every request while it lasts.
- **Read-only mode is judged by the request's method,** so a route is let through only when its own middleware holds `AllowWhileImpersonatingMiddleware`.
- **It ends by itself** at its time limit, when the other user is gone, when the rule says no, and with the impersonator's own session.

### Changing an email address

- **The address in use changes only once the new one is proven,** by its code, typed in while signed in, after the current password was checked.
- **The address, its verified state and a new stamp are written in one statement,** so the other sessions end with the change.
- **The old address is told,** when it had been verified.
- **A change that waits changes nothing about the account,** and is dropped after `auth.emailChange.pendingExpiry`.
- **A password reset cancels a change that waits,** so someone who took an account over and asked to move it cannot finish the move after the owner takes it back.
- **An admin's change is safe by default:** the new address is unverified, and the user is signed out everywhere.

### Isolation

- **No long-lived object holds a user.** A request's sign-in state is kept against that request alone.
- **No shared cache stores a response of a route that loads the user.**
- **A stream is ended as its own request,** so nothing of the request that ended it reaches its teardown.

### The `Auth` log channel

Auth logs on its own channel: failed sign-ins at debug level, signing in as another user at info level, and what went wrong at warning and error level. No record is given an address, a password, a token or a code, though a failed send's `error` carries the mail server's own reply, which can name the address. `SignInFailedEvent` holds the address that was typed: a listener that keeps it is responsible for it.

With `logging.processors.userId` on, as it is in a new app, every log record of a signed-in request carries the user's id ([Processors](../logging/processors.md)). An id ties a record to a person, which matters to your privacy policy and to how long you keep logs.

---

## What stays your app's to do

- **Put a robot check on the public forms,** until rate limiting exists ([Recipes — A robot check on the public forms](./recipes.md#a-robot-check-on-the-public-forms)).
- **Pass `Auth.createUser()` the fields of a validated request,** never a raw body: a column of your own, such as `isAdmin`, is one auth cannot tell from any other.
- **Ask for a verified address where it matters,** such as before payments or inviting other people ([Email verification](./email-verification.md#when-to-ask-for-a-verified-address)).
- **Keep admin routes behind a middleware of your own,** and keep the rule for signing in as another user as strict as your admins' rights ([Protecting routes — An admin-only route](./protecting-routes.md#an-admin-only-route)).
- **Serve the app over HTTPS, with `app.url` its real address,** name the session cookie `__Host-user_session`, and send auth mail by a queue worker ([Going to production](./going-to-production.md)).
- **Keep the logs of whatever sits in front of your app private,** since a proxy may log a link's address with its token.

---

## Risks auth accepts for now

- **No rate limiting.** Nothing limits sign-in attempts, reset requests, verification codes or magic links, including the processor time a flood of sign-in attempts costs, since each runs a password check. One address is sent at most one email of a kind per `resendAfter`, but nothing limits many addresses or many sign-ups. Until rate limiting exists, put a robot check on the public forms, and use `SignInFailedEvent` to react to repeated failures.
- **Sign-up says when an address is taken,** and so does a signed-in user's request to change to one. [Recipes — Hiding whether an address has an account](./recipes.md#hiding-whether-an-address-has-an-account) shows a sign-up that does not.
- **A reset request's time can say whether an address has an account** when the email is sent inside the request: a real account's request waits for the mail server. Sent by a queue worker, the difference is one queued job. Production warns as the server starts when it is not.
- **A client with no session can make the app store small sessions,** by asking for a page that holds a form or for the CSRF token, since the token lives in a session. Sessions with no user expire and are pruned.
- **A proxy in front of the app may log a link's address with its token.** The token works once, for minutes, or a day for a first-password link, and the starter kit's pages take it out of the address once they have read it.
- **A stream on another server stays open for up to `auth.streams.recheckInterval`** after its session ends, thirty seconds by default; with the recheck turned off, until its client disconnects ([Streams and signed-in users](./streams.md)).
- **A queue worker that stops between making a link or a code and sending it leaves it unsent,** so the person's next request waits out the gap. The job is recorded as failed.

---

## Related

- [Staying secure](../security/staying-secure.md) — the practices for a whole app.
- [CSRF protection](../session/csrf.md) — requests from other sites.
- [Session security](../session/security.md) — the session the user is kept in.
- [Going to production](./going-to-production.md) — the settings to check before launch.
- [Not here yet](./not-here-yet.md) — rate limiting and what else is planned.
- [Recipes](./recipes.md) — a robot check, and hiding whether an address has an account.
