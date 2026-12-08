# Going to production

What to set and check before real people sign in to your app. The general [production checklist](../deployment/config-and-env-in-production.md) covers the rest of the app; this page is what auth adds to it.

---

## Before you launch

- [ ] **`APP_URL` is the address people reach the app at, over `https`.** Every emailed link is built on it, and the CSRF check compares a request's `Origin` with it. The server warns as it starts, in production, when it is not `https`.
- [ ] **Auth mail is sent by a queue worker:** `auth.mail.queued` on, a queue connection with the `database` driver, and a worker running that serves the queue the mail goes on ([Auth mail — How a mail is sent](./auth-mail.md#how-a-mail-is-sent)).
- [ ] **A real mailer, and `MAIL_FROM_ADDRESS` on your app's own domain,** so auth emails are delivered and not marked as spam ([Mail — Going to production](../mail/going-to-production.md)).
- [ ] **The session cookie is named `__Host-user_session`,** in `config/session.ts`, which a browser only accepts over `https`, from the app's own host, for the whole site ([Session security](../session/security.md)).
- [ ] **A robot check guards the public forms,** since nothing yet limits how often they are used ([Recipes — A robot check on the public forms](./recipes.md#a-robot-check-on-the-public-forms)).
- [ ] **The tables are installed** on the production database, with `users:install` or `auth:install-tables`, and the app's migrations have run after them with `db:migrate`, which add any column of your own ([Migrations — Deploying a release with migrations](../database/migrations.md#deploying-a-release-with-migrations)).
- [ ] **Something prunes expired links and codes:** a queue worker on a `database` connection, which runs the hourly prune, or `bun voltis auth:prune` from cron ([Setting up — Pruning](./setting-up.md#pruning)).
- [ ] **`hashing.normalisePasswords` is decided** before the first password is stored. Changing it later stops some stored passwords from matching ([Hashing passwords](../hashing/passwords.md)).
- [ ] **Your logs' retention suits user ids.** With `logging.processors.userId` on, every record of a signed-in request names its user ([Processors](../logging/processors.md)).
- [ ] **The starter kit's pages and emails are in your own words,** and every `TODO (before launch)` in the app is done: the app's `README.md` lists them.

---

## Why auth mail goes through a worker

A request that sends an email itself waits for the mail server, and only a request for an address with an account sends one. So the time a reset request takes would tell anyone whether an address has an account, and each request would also take as long as the mail server does. A worker sends the email after the request has answered, so every request answers in the same time, and quickly.

In production, the server warns as it starts when a reset link or a magic link would be sent inside the request: with `auth.mail.queued` off, or on the `sync` queue connection.

The job runs once: an email that could not be sent is recorded in the failed jobs table and not tried again, so nobody gets it twice, and the person asks for another. Watch the failed jobs table for mail that is not going out ([Inspecting the queue](../queue/inspecting-the-queue.md)).

---

## What a proxy logs

A reset link, a first-password link and a magic link carry their token in their address, so a proxy, a load balancer or a CDN in front of your app may write the token into its logs. The framework hides it in every address it logs itself, and the starter kit's pages take it out of the browser's address once they have read it, but what sits in front of the app is yours. A token works once, for minutes, or a day for a first-password link, so a logged one is of little use; still keep those logs as private as your own.

---

## What the server checks as it starts

These stop the server, naming what to fix:

- a route that loads the user, in an app that never called `Auth.configure()`;
- a mail class named in `Auth.configure()` that the container cannot build;
- an empty `app.url`, in an app that names a mail class;
- a queue connection named in `config/auth.ts` that `config/queue.ts` does not declare.

And these log a warning on the `Auth` channel, in production:

- auth mail with no default sender;
- a reset link or a magic link sent inside the request;
- `app.url` that is not `https`;
- `auth.streams.recheckInterval` set to `null`.

A boot or a start that warns still runs. Read its warnings once after each deploy.

---

## Related

- [Production checklist](../deployment/config-and-env-in-production.md) — every setting of a production app.
- [Security](./security.md) — what auth guarantees, and the risks it accepts.
- [Auth mail](./auth-mail.md) — the ways a mail is sent.
- [Setting up](./setting-up.md) — the tables, and the checks as the server starts.
- [Recipes](./recipes.md) — the robot check on the public forms.
- [Staying secure](../security/staying-secure.md) — the practices for a whole app.
