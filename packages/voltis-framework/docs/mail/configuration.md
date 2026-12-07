# Configuration

Mail is set up in `config/mail.ts`, a file every app has. It names the mailer a send uses, who mail is from, the mail servers mail is handed to, and what queued mail and the mail history get by default. Most of its settings read an environment variable, so moving an app from development to production is a change to its `.env`, not to the file.

---

## The file as shipped

A new app's `config/mail.ts`:

```typescript
// config/mail.ts
import { env } from 'voltis/config';
import { Duration } from 'voltis/datetime';
import { Backoff } from 'voltis/job';
import type { MailConfigShape, MailEncryption } from 'voltis/mail';

export const mailConfig: MailConfigShape = {
    /**
     * The mailer a send uses when the call names none: a key of `mailers`
     * below. 'log' writes each mail to the app's log files and sends
     * nothing, so a fresh app needs no mail server. It is for development:
     * set MAIL_MAILER=smtp where mail must be sent.
     */
    default: env<string>('MAIL_MAILER', 'log'),

    // Who a mail is from when neither the send nor the mail says.
    from: {
        address: env<string>('MAIL_FROM_ADDRESS', 'hello@example.com'),

        // The name shown beside the address. null shows the address alone.
        name: env<string | null>('MAIL_FROM_NAME', null),
    },

    mailers: {
        smtp: {
            driver: 'smtp',
            host: env<string>('MAIL_HOST', '127.0.0.1'),
            port: env<number>('MAIL_PORT', 587),

            // null logs in as nobody, for a mail server that asks for no login.
            username: env<string | null>('MAIL_USERNAME', null),
            password: env<string | null>('MAIL_PASSWORD', null),

            /**
             * How the connection is encrypted. 'starttls' opens the
             * connection and upgrades it before anything else is said (port
             * 587); a server that offers no upgrade is refused. 'tls'
             * encrypts from the first byte (port 465). 'none' is for a mail
             * server on this machine, never for one reached over a network.
             */
            encryption: env<MailEncryption>('MAIL_ENCRYPTION', 'starttls'),

            // How long to wait for the connection to open.
            connectTimeout: Duration.ofSeconds(10),

            // How long to wait for the server's greeting once it has.
            greetingTimeout: Duration.ofSeconds(10),

            // How long the connection may go with nothing sent or received:
            // a send that waits this long is given up, and with pool on, an
            // open connection that sits unused this long is closed.
            idleTimeout: Duration.ofSeconds(30),

            // true keeps connections to the mail server open between sends,
            // which is quicker for a queue worker that sends many.
            pool: false,
        },

        log: { driver: 'log' },
    },

    /**
     * What a queued mail gets when neither the call nor its class says
     * otherwise.
     */
    queue: {
        // The queue connection: a name from config/queue.ts, or null for
        // the default one.
        connection: null,

        // The queue a mail goes on, or null for the default queue. Any name
        // but 'voltis', the queue the framework keeps for its own jobs.
        queue: null,

        // One attempt means a queued mail is never sent twice. With more, a
        // mail the server could not be reached for is tried again, and can
        // then arrive twice if a worker is lost just after sending it.
        maxAttempts: 1,

        // How long a mail waits between attempts, when it has more than one.
        backoff: Backoff.fixed(Duration.ofMinutes(1)),
    },

    /**
     * The record of what was sent: one row for each mail's outcome, with
     * its recipients and subject and never its body. It is kept in the
     * database, so it is off until the app has one. To turn it on, set
     * MAIL_HISTORY_ENABLED=true and create the table with
     * `bun voltis mail:install-table`.
     */
    history: {
        enabled: env<boolean>('MAIL_HISTORY_ENABLED', false),

        // The connection the table is on: a name from config/database.ts,
        // or null for the default connection.
        connection: null,

        // Change the name if your app already has a table called that.
        table: 'mail_history',

        // A row is removed once it is this old.
        retention: Duration.ofDays(30),

        prune: {
            // The queue connection the hourly removal of old rows runs on:
            // a name from config/queue.ts, or null for the default one.
            queueConnection: null,
        },
    },
};
```

And the mail lines of a new app's `.env`, copied from `.env.example`:

```bash
MAIL_MAILER=log
#MAIL_HOST=smtp.example.com
#MAIL_PORT=587
#MAIL_USERNAME=
#MAIL_PASSWORD=
# starttls (port 587), tls (port 465), or none for a mail server on this machine.
#MAIL_ENCRYPTION=starttls
MAIL_FROM_ADDRESS=hello@example.com
#MAIL_FROM_NAME=
# true keeps a record of each mail's outcome in the database. It needs a
# database, and the table bun voltis mail:install-table creates.
MAIL_HISTORY_ENABLED=false
```

A fresh app sends nothing: `MAIL_MAILER=log` writes each mail to the log, so no mail server is needed to develop. A line left commented out takes the default in `config/mail.ts`. A line with no value after the `=` fails the boot ([What the boot checks](#what-the-boot-checks)).

---

## Which mailer sends: `default`

`default` names the mailer a send uses when the call names none. It must be a key of `mailers`: `'log'` or `'smtp'` in a new app, through `MAIL_MAILER`. A call names another mailer with `Mail.mailer(name)` ([More than one mailer](#more-than-one-mailer)).

---

## Who mail is from: `from`

`from` is the sender of every mail that names none itself. A mail's sender is chosen in this order:

1. the call's `from()`, as in `Mail.to(user.email).from('billing@example.com').send(...)`;
2. the mail class's `from()` method, or an inline mail's `from`;
3. `from` in `config/mail.ts`.

With none of them, the send fails with a [`MailContentError`](./errors.md#mailcontenterror) (`no-sender`).

**The shipped address, `hello@example.com`, is a placeholder.** Replace it with `MAIL_FROM_ADDRESS`, on the domain the app sends from, before any mail goes to a real inbox. Nothing warns while it is left as it is. `MAIL_FROM_NAME` is the name shown beside it, such as `Acme`; with none, the address is shown alone.

---

## The mailers

A mailer is one entry of `mailers`: a name, and the driver that hands its mail on. The drivers are `log` and `smtp`.

### `log`

```typescript
log: { driver: 'log' },
```

The `log` mailer sends nothing. It writes each mail to the app's log, on the `Mail` channel at `info`, and resolves the send as if every recipient had taken it:

```
2026-11-27 10:26:49 [Voltis] [Mail]         INFO   The 'log' mailer wrote a mail to the log, and sent nothing: its driver is 'log'.
  context={ messageId="<a2505dfc-35cb-4b24-844f-8ded44b0c84c@example.com>", from="hello@example.com", to=["ada@example.com"], cc=[], bcc=[], replyTo=[], subject="Welcome, Ada", headers=[], text="Welcome, Ada.\n\nYour account is ready.", html=null, attachments=[] } extra={ env="development" }
```

- **The whole mail is written:** the sender, every recipient list, the subject, the headers and both bodies. A link in a mail can be followed straight from the log, which is what makes it useful for working on sign-up and password-reset mail.
- **A file is named, never written out:** each attachment as its name, media type and size, and an embedded image with its content id.
- **It is for development and tests only.** A mail's body can hold links that work only once or for a short time, such as a password reset link or a magic sign-in link, and this mailer writes them to the log. In production the boot warns when the default mailer uses it ([What the boot checks](#what-the-boot-checks)).

### `smtp`

The `smtp` mailer hands each mail to an SMTP server: a mail provider's, or a server of your own.

| Setting | What it is | When left out |
|---|---|---|
| `driver` | `'smtp'` | Required |
| `host` | The server's host name or address, with no spaces | Required |
| `port` | A whole number from 1 to 65,535 | `587` |
| `username` | The login's name, or `null` for a server that asks for no login | `null` |
| `password` | The login's password, or `null`. Set only with a `username` | `null` |
| `encryption` | `'starttls'`, `'tls'` or `'none'` ([Encryption](#encryption)) | `'starttls'` |
| `connectTimeout` | How long to wait for the connection to open | 10 seconds |
| `greetingTimeout` | How long to wait for the server's greeting once the connection is open | 10 seconds |
| `idleTimeout` | How long the connection may go with nothing sent or received before the send is given up. With `pool` on, it also closes an open connection that sits unused this long | 30 seconds |
| `pool` | `true` keeps connections open between sends ([Keeping connections open](#keeping-connections-open-pool)) | `false` |

The waits are `Duration`s of a fixed length, longer than zero and no longer than a timer can run, a little under 25 days. A wait that runs out fails the send with a [`MailTransportError`](./errors.md#mailtransporterror).

Nothing is opened at boot. A mailer connects to its server the first time it sends, so an app that never sends through a mailer never opens a connection for it.

### Encryption

| `encryption` | What happens | Port it is used on |
|---|---|---|
| `'starttls'` | The connection opens plain and is upgraded with STARTTLS before anything else is said. A server that offers no STARTTLS is refused, so nothing is ever sent in plain text | 587 |
| `'tls'` | The connection is encrypted from its first byte | 465 |
| `'none'` | No encryption. For a mail server on the same machine, such as a test server, never for one reached over a network | Whatever the server listens on |

**The port is not chosen for you.** `port` is 587 when left out, whatever `encryption` says, so a mailer set to `'tls'` sets `MAIL_PORT=465` too.

**The server's certificate is always checked,** for `'starttls'` and `'tls'` alike: a certificate that is not trusted, or that names another host, fails the send with a `MailTransportError`. No setting turns the check off, and none names a certificate authority of the app's own, so a server whose certificate the system does not trust cannot be used over an encrypted connection.

---

## Sending through a provider

Voltis sends mail over SMTP, and nearly every mail provider can be reached that way, so no driver for a provider's API is needed to go live. Whatever the provider, it gives you the same few values, and each goes in one variable:

| What the provider gives you | Where it goes |
|---|---|
| The SMTP server's host name | `MAIL_HOST` |
| The port, and whether it uses STARTTLS or TLS | `MAIL_PORT`, `MAIL_ENCRYPTION` |
| A username | `MAIL_USERNAME` |
| A password, or an API key used as the password | `MAIL_PASSWORD` |
| A domain you have verified with it | `MAIL_FROM_ADDRESS`, an address on that domain |

Then `MAIL_MAILER=smtp`, so the `smtp` mailer is the default.

### Resend, as an example

Resend's SMTP server is `smtp.resend.com`. The username is `resend`, and the password is a Resend API key. Port 465 is encrypted from the first byte, and 587 takes STARTTLS:

```bash
MAIL_MAILER=smtp
MAIL_HOST=smtp.resend.com
MAIL_PORT=465
MAIL_ENCRYPTION=tls
MAIL_USERNAME=resend
MAIL_PASSWORD=re_your_api_key
MAIL_FROM_ADDRESS=accounts@example.com
MAIL_FROM_NAME=Acme
```

The sender must be on a domain you have verified with Resend. `MAIL_PORT=587` with `MAIL_ENCRYPTION=starttls` works as well.

Another provider differs only in the values. Keep the password or key out of the repository: it belongs in the server's environment, as every secret does ([Config and env in production](../deployment/config-and-env-in-production.md)).

### More than one mailer

An app can declare as many mailers as it needs, under names of its own: one provider for account mail and another for newsletters, say.

```typescript
// config/mail.ts, the mailers block
mailers: {
    smtp: {
        driver: 'smtp',
        host: env<string>('MAIL_HOST', '127.0.0.1'),
        port: env<number>('MAIL_PORT', 587),
        username: env<string | null>('MAIL_USERNAME', null),
        password: env<string | null>('MAIL_PASSWORD', null),
        encryption: env<MailEncryption>('MAIL_ENCRYPTION', 'starttls'),
    },

    newsletter: {
        driver: 'smtp',
        host: 'smtp.newsletters.example.com',
        port: 465,
        username: env<string | null>('NEWSLETTER_MAIL_USERNAME', null),
        password: env<string | null>('NEWSLETTER_MAIL_PASSWORD', null),
        encryption: 'tls',
        pool: true,
    },

    log: { driver: 'log' },
},
```

A variable of the app's own, such as `NEWSLETTER_MAIL_PASSWORD`, is declared in `env.schema.ts` like any other ([Environment variables](../config/env.md)). A send names the mailer with `mailer()`:

```typescript
// modules/Newsletter/Application/Actions/SendIssue/SendIssueHandler.ts
import { MailManager } from 'voltis/mail';
import { Handler } from '@shared/Application/Handlers/Handler';
import type { SendIssueAction } from './SendIssueAction';
import { NewsletterIssueMail } from '@modules/Newsletter/Application/Mail/NewsletterIssueMail';

export class SendIssueHandler extends Handler
{
    public constructor(private readonly mail: MailManager)
    {
        super();
    }

    public async handle(action: SendIssueAction): Promise<void>
    {
        await this.mail
            .mailer('newsletter')
            .to(action.subscriberEmail)
            .queue(NewsletterIssueMail, { issueId: action.issueId });
    }
}
```

`Mail.mailer('newsletter')` is the same call through the facade. A name `config/mail.ts` does not declare throws [`UnknownMailerError`](./errors.md#unknownmailererror), and a queued mail keeps the name of its mailer, so the worker sends it through the same one ([Sending mail](./sending-mail.md)).

---

## Keeping connections open: `pool`

With `pool: false`, as shipped, each mail opens a connection to the server, sends, and closes it. With `pool: true`, a mailer keeps its connections open once a mail has been sent and hands the next mail to one that is free, which saves the connection, the encryption and the login on every mail after the first. That is quicker for a process that sends many mails, above all a queue worker.

**Where the open connections live.** Each process that sends mail keeps its own connections, on its main thread. The web server holds them for the mail it sends with `send()`, and each queue worker holds its own for the queued mail it delivers. Nothing is shared between processes, so three workers hold up to three sets. A process opens its connections at its first send through the mailer, and closes them when it shuts down.

**What a pool holds.** These limits are fixed: `config/mail.ts` has no setting for them.

| | |
|---|---|
| Open connections, per mailer, in one process | At most 5 |
| Mails sent over one connection | 100, after which it is closed and a new one opened |
| A connection with nothing to send | Closed once `idleTimeout` has passed with nothing sent or received, or after four minutes, whichever comes first |
| A mail whose connection closed before it was sent | Handed to another connection, up to five times |
| How many mails a second | No limit of the mailer's own |

**At shutdown,** a send that is under way still finishes, and its connection is closed once it has. A send still waiting for a free connection fails with a `MailTransportError`. Turn `pool` on where many mails go out of one process, and leave it off for an app that sends a mail now and then, where an open connection would mostly sit idle.

---

## Queued mail: `queue`

What a queued mail gets when neither the call nor its mail class says ([Queueing mail](./queueing-mail.md)):

- **`connection`** is the queue connection, a name from `config/queue.ts`, or `null` for its default one. A name `config/queue.ts` does not declare fails the boot.
- **`queue`** is the queue a mail goes on, or `null` for the connection's default queue. Any name but `voltis`, which the framework keeps for its own jobs.
- **`maxAttempts`** is how many attempts a queued mail gets: `1`, so a queued mail is never sent twice unless it asks for more.
- **`backoff`** is how long a mail waits between attempts, when it has more than one.

What none of them says is left to `config/queue.ts`.

---

## The mail history: `history`

The record of each mail's outcome, kept in the database ([The mail history](./mail-history.md)):

- **`enabled`** turns it on, through `MAIL_HISTORY_ENABLED`. It is off in a new app, which may have no database.
- **`connection`** is the database connection the table is on, a name from `config/database.ts`, or `null` for its default one.
- **`table`** is the table's name, `mail_history` by default: letters, digits and underscores, starting with a letter or an underscore, and at most 47 bytes long.
- **`retention`** is how old a row may get before the hourly prune removes it: 30 days. A `Duration` of a fixed length, longer than zero.
- **`prune.queueConnection`** is the queue connection the hourly prune runs on, or `null` for the default one.

---

## Environment variables

Every variable the shipped `config/mail.ts` reads, as the shipped `env.schema.ts` declares it:

| Variable | Setting | Type | When left out |
|---|---|---|---|
| `MAIL_MAILER` | `default` | text | `log` |
| `MAIL_HOST` | `mailers.smtp.host` | text, not empty | `127.0.0.1` |
| `MAIL_PORT` | `mailers.smtp.port` | number | `587` |
| `MAIL_USERNAME` | `mailers.smtp.username` | text, not empty | `null` |
| `MAIL_PASSWORD` | `mailers.smtp.password` | text, not empty | `null` |
| `MAIL_ENCRYPTION` | `mailers.smtp.encryption` | `starttls`, `tls` or `none` | `starttls` |
| `MAIL_FROM_ADDRESS` | `from.address` | text, not empty | `hello@example.com` |
| `MAIL_FROM_NAME` | `from.name` | text, not empty | `null` |
| `MAIL_HISTORY_ENABLED` | `history.enabled` | `true` or `false` | `false` |

"Not empty" means a line such as `MAIL_PASSWORD=` fails the boot, rather than standing for "no password". For a mail server that asks for no login, leave `MAIL_USERNAME` and `MAIL_PASSWORD` out, or keep their lines commented out.

---

## What the boot checks

The Mail module checks `config/mail.ts` as the app boots, so a mistake stops the boot with an error that names it, never later on the first mail.

- **A missing file** fails with [`MailConfigMissingError`](./errors.md#mailconfigmissingerror). Every app ships `config/mail.ts`, and nothing stands in for it.
- **A value that is wrong** fails with [`MailConfigInvalidError`](./errors.md#mailconfiginvaliderror), which names the setting and what is wrong with it: a `default` that names no mailer, a driver that is neither `smtp` nor `log`, a host with spaces, a port out of range, a password with no username, an encryption mode or a wait outside its domain, a `from` that is not an address, a queue option outside its domain, a table name that is not a plain identifier or is too long, a queue, history or prune connection that `config/queue.ts` or `config/database.ts` does not declare. The message never repeats a value, apart from a connection name the other config files do not declare, so a password written under the wrong key never reaches a log through it.
- **An empty `MAIL_*` value** fails before the config is read, when the environment is checked:

  ```
  Environment variable validation failed (1 issue):
    - MAIL_PASSWORD: expected a non-empty string
  ```

- **With the history on,** the database connection it is kept on must be one `config/database.ts` declares, and so must the queue connection its prune runs on in `config/queue.ts`. The table itself is not checked at boot ([The mail history](./mail-history.md)).

In production (`APP_ENV=production`), settings that suit development are warned about on the `Mail` channel. Neither stops the boot:

```
The default mailer, 'log', uses the 'log' driver, so no mail leaves this server: each one is written to the log, with its links. Set MAIL_MAILER to a mailer that sends.
```

```
The mailer 'smtp' reaches its mail server with no encryption (encryption: 'none'), so mail and the login cross the network in plain text. Use 'starttls' or 'tls'.
```

**A password is never logged.** No config error repeats a value other than a connection's name, the `log` mailer writes nothing of any mailer's settings, and a `MailTransportError` carries the server's own words, which never echo the password.

---

## `app.url` and mail

Two things in every mail come from the app's own address rather than from `config/mail.ts`:

- **Links.** Every link a mail class or a mail view builds is a full URL on `app.url`, since an inbox has no page a path could be read against. So `APP_URL` must be the app's public address in every process that sends mail, the queue workers included, and an app whose `app.url` is `''` cannot build a link in a mail: the helper throws `InvalidApplicationUrlError` ([URL generation — Links in a mail](../core-concepts/url-generation.md#links-in-a-mail)).
- **The `Message-ID`.** Each mail's id, such as `<a2505dfc-35cb-4b24-844f-8ded44b0c84c@example.com>`, is made by the framework when the mail is sent or queued, and is on the domain of `mail.from`'s address. With no `mail.from`, it is on the domain of the sender the call named, and with neither, on `app.url`'s host, or `localhost` when there is none. The id is the key a mail's events and its history row share.

---

## The types of `config/mail.ts`

The file is typed `MailConfigShape`, from `voltis/mail`, and each of its parts has a type of its own there, for code that builds a part of it:

| Type | What it types |
| --- | --- |
| `MailConfigShape` | The whole file |
| `MailSenderConfig` | `from`: `address`, and `name` |
| `MailerConfig` | One mailer: a `SmtpMailerConfig` or a `LogMailerConfig` |
| `SmtpMailerConfig` | An `smtp` mailer and its settings |
| `LogMailerConfig` | A `log` mailer, which has no settings but its driver |
| `MailQueueConfig` | `queue` |
| `MailHistoryConfig` | `history` |
| `MailEncryption` | The encryption modes, as values to compare against: `StartTls`, `Tls` and `None` |

---

## Related

- [Sending mail](./sending-mail.md) — the call a mailer is used through, and `Mail.mailer()` to choose one.
- [Queueing mail](./queueing-mail.md) — what the `queue` defaults decide, and how a call or a mail class overrides them.
- [The mail history](./mail-history.md) — the `history` settings in use: the table, its install and its prune.
- [Going to production](./going-to-production.md) — the settings to change before real mail goes out.
- [Mail errors](./errors.md) — `MailConfigMissingError`, `MailConfigInvalidError`, `MailTransportError` and the rest.
- [Environment variables](../config/env.md) — how `env.schema.ts` checks a variable, and `allowEmpty: false`.
