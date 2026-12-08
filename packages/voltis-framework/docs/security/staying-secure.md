# Staying secure

Voltis is secure by default where it can be: cookies are encrypted, responses for one visitor are kept out of shared caches, views escape what they write, and a request that changes something must come from your own pages. Some of what keeps an app secure is still yours to do. These tips gather it in one place, each with the page that explains it.

---

## Before you deploy

- **Set `APP_ENV=production`.** Cookies are then sent `Secure`, over HTTPS only, and the production warnings are turned on ([Cookies](../core-concepts/http/cookies.md)).
- **Keep `APP_DEBUG` off.** Debug mode is for development, and a production server that boots with it on warns. An error answer never shows a stack trace or server detail, whatever it says.
- **Set `app.url` to your real `https` address.** Links, redirects and the links in auth mail are built on it, never on the request's `Host` header, and the CSRF check compares a request's `Origin` with it ([URL generation](../core-concepts/url-generation.md), [CSRF protection](../session/csrf.md#where-the-request-came-from)).
- **Serve the app over HTTPS from a proxy in front of it,** and let nothing reach it any other way. With Cloudflare, use a Cloudflare Tunnel or the Full (strict) encryption mode, never Flexible ([HTTPS and TLS](../deployment/https-and-tls.md)).
- **Set `TRUSTED_HOSTS` and `TRUSTED_PROXIES`.** The first refuses a request for a host you do not serve, and the second lets the client's real address and scheme through a proxy you run ([Trusted hosts](../core-concepts/http/trusted-hosts.md), [Trusted proxies](../core-concepts/http/trusted-proxies.md)).
- **Keep the keys and the pepper secret, and out of the repository.** `APP_KEY` encrypts cookies, cursors and encrypted columns, and `APP_HASH_PEPPER` is part of every password hash: both belong in the server's environment ([Encryption — Configuration](../encryption/configuration.md), [Hashing — Pepper](../hashing/pepper.md)).
- **Name the session cookie with `__Host-`,** such as `__Host-user_session`, so no other subdomain can plant one ([Sessions — Security](../session/security.md#the-cookie)).
- **Review the security headers and the content security policy.** A policy with a nonce lets a page run only the scripts its own views wrote ([Security headers](../core-concepts/http/security-headers.md#content-security-policy)).
- **Use `bootCheck: 'require'`,** so a server that cannot reach its database does not start and take traffic ([Database — Monitoring](../database/monitoring.md#the-boot-health-check)).

## Requests and forms

- **A `GET` never changes anything.** The CSRF check lets `GET`, `HEAD` and `OPTIONS` through, so put anything that changes data behind `POST`, `PUT`, `PATCH` or `DELETE` ([CSRF protection — A `GET` never changes anything](../session/csrf.md#a-get-never-changes-anything)).
- **Keep the CSRF check on every route that changes something** for a signed-in visitor. A new app's web group runs it, and the server warns as it starts about a route that keeps a session without it ([CSRF protection](../session/csrf.md)).
- **Put routes another program calls outside the web group,** with no session, in the API group or a group of your own ([CSRF protection — Routes a script calls](../session/csrf.md#routes-a-script-calls)).
- **Validate every input, and pass on only a validated request's fields.** Never spread a raw request body into a write ([Form requests](../validation/form-requests.md), [Creating and deleting users](../auth/creating-and-deleting-users.md)).
- **Parse JSON you read yourself with `PrototypeSafeJson.parse()`, not `JSON.parse`.** Voltis refuses a request body or query string holding a key that could change an object's prototype before your code runs, but text you read with `request.text()` and parse yourself is not checked ([PrototypeSafeJson](../utilities/prototype-safe-json.md), [Input expansion](../core-concepts/http/input-expansion.md#a-key-that-could-change-a-prototype-400-unsafe_input_key)).
- **Build links and redirects from `app.url` and named routes,** never from the request's `Host` ([URL generation](../core-concepts/url-generation.md), [Redirects](../core-concepts/redirects.md)).

## Sessions

- **Choose the session's lifetimes for your app.** The idle timeout and the absolute lifetime decide how long a forgotten browser stays signed in ([Sessions — Configuration](../session/configuration.md)).
- **Sign users out of their other sessions when a password changes.** The Auth module does it by default, on a reset and on a change ([Passwords](../auth/passwords.md)).
- **Keep secrets out of a session's values.** The cookie is encrypted, but the values are stored in the database as they are ([Sessions — Security](../session/security.md#what-the-session-does-not-do)).
- **Run the prune.** Expired sessions never load, but the prune clears them from the table ([Sessions — Commands and pruning](../session/commands-and-pruning.md#the-scheduled-prune)).

## Users and sign-in

- **Put a robot check on the public forms** that send email or check a password, until rate limiting is here ([Authentication recipes — A robot check on the public forms](../auth/recipes.md#a-robot-check-on-the-public-forms)).
- **Ask for a verified address where it matters,** such as before a payment or an invitation ([Email verification — When to ask for a verified address](../auth/email-verification.md#when-to-ask-for-a-verified-address)).
- **Keep admin routes behind a middleware of your own** that reads a column of your users table, in the web and auth groups ([Protecting routes — An admin-only route](../auth/protecting-routes.md#an-admin-only-route)).
- **Write a strict rule for signing in as another user,** and keep it read-only unless you need more ([Signing in as another user](../auth/signing-in-as-another-user.md)).
- **Send auth mail from a queue worker,** so a request for a reset link takes the same time for every address ([Auth mail — How a mail is sent](../auth/auth-mail.md#how-a-mail-is-sent)).
- **Send from an address on your own domain** with `MAIL_FROM_ADDRESS`, so auth mail is trusted and reaches the inbox ([Mail — Going to production](../mail/going-to-production.md)).

[Authentication — Security](../auth/security.md) lists what the Auth module guarantees, and the risks it accepts.

## Output and errors

- **Let views escape what they write.** Every value in a template is escaped for the place it sits in; `raw()` is only for HTML your app already trusts ([Escaping](../views/escaping.md)).
- **Clean HTML a visitor wrote** with the sanitiser before you show it, in a view or with `v-html` in a Vue page ([Sanitising HTML](../views/sanitising-html.md)).
- **Keep server detail on the server.** An error answer tells the client what was wrong with its request, and an exception's `clientMessage` is what the client sees, while its own message stays in the log ([Exceptions — What the client is told](../core-concepts/exceptions.md#what-the-client-is-told)).

## Data and logs

- **Hash passwords through `Hash`, with a pepper,** and decide `hashing.normalisePasswords` before the first password is stored. The Auth module does both for users' passwords ([Hashing — Passwords](../hashing/passwords.md)).
- **Encrypt what must be encrypted at rest** with an encrypted column ([Encrypted columns](../database/query-builder/encrypted-columns.md)).
- **Keep log masking on, and add your own secret field names to it.** Every record has its passwords, tokens and credential headers hidden before it is written; a field of your app's that holds a secret under its own name needs adding to the list ([Hiding secrets](../logging/masking.md)).
- **Decide how long logs are kept.** A signed-in user's id is on each record of their requests, which ties those records to a person ([Processors](../logging/processors.md#useridprocessor)).

## What Voltis does not do for you yet

Rate limiting, API tokens, roles and policies, and two-factor sign-in are not here yet. [Authentication — Not here yet](../auth/not-here-yet.md) lists each, with what to do today.

---

## Related

- [Deployment checklist](../deployment/config-and-env-in-production.md#deployment-checklist) — every setting a production server needs.
- [Authentication — Security](../auth/security.md) — what the Auth module guarantees, and the risks it accepts.
- [Authentication — Going to production](../auth/going-to-production.md) — the checklist for an app that signs users in.
- [CSRF protection](../session/csrf.md) — the check on every request that can change something.
- [Sessions — Security](../session/security.md) — what the session defends against.
