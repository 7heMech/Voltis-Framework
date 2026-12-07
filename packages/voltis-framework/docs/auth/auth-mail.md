# Auth mail

Every email auth sends is a mail class of your app's own, written as any [mail class](../mail/mail-classes.md) is, with its own subject, words and look. The framework makes the link or the code, and hands it to your class; your class writes the email around it.

---

## The bases

Each email has a base in `voltis/auth`, which your class extends, and a key in `Auth.configure()`'s `mail`:

| Key | Base | Sent | What the base hands your class, as `this.props` |
|---|---|---|---|
| `passwordReset` | `PasswordResetMail` | When someone asks for a reset link | `resetUrl`, `expiresAt` |
| `firstPassword` | `FirstPasswordMail` | When your code makes an account with no password | `setPasswordUrl`, `expiresAt` |
| `emailVerification` | `EmailVerificationMail` | When a user asks for a code to verify their address | `code`, `expiresAt`, `verifyUrl` |
| `magicLink` | `MagicLinkMail` | When someone asks for a magic sign-in link | `signInUrl`, `expiresAt` |
| `emailChangeCode` | `EmailChangeCodeMail` | To the new address, when a user asks to change theirs | `code`, `expiresAt` |
| `emailChangeNotice` | `EmailChangeNoticeMail` | To the old address, once a change stands | `newEmail`, `changedAt` |

- **A link is a full URL on `app.url`,** with its token as `?token=`. `verifyUrl` is the verify page, and carries no token: the code is the proof.
- **A code is written `XXXX-XXXX`,** as the user types it.
- **`expiresAt` and `changedAt` are `Instant`s,** from `voltis/datetime`, to write in whatever words suit your app.

An email you leave out of `Auth.configure()` is never sent: a call that would send it throws `AuthMailNotConfiguredError`, before any address is looked up. A class that does not extend its email's base is refused as the app boots, with `AuthMailClassError`, and one the container cannot build stops the server as it starts.

---

## A class and its view

The starter kit's reset email:

```typescript
// modules/Users/Application/Mail/ResetPasswordMail.ts
import { PasswordResetMail } from 'voltis/auth';
import { text } from 'voltis/mail';

import { ExpiryPhrase } from '@modules/Users/Application/Mail/ExpiryPhrase';
import { ResetPasswordMailView } from '@modules/Users/Application/Mail/Views/ResetPasswordMailView';

export class ResetPasswordMail extends PasswordResetMail
{
    public override subject(): string
    {
        return 'Reset your password';
    }

    public override html(): ResetPasswordMailView
    {
        return new ResetPasswordMailView({
            resetUrl: this.props.resetUrl,
            worksFor: ExpiryPhrase.until(this.props.expiresAt),
        });
    }

    public override text(): string
    {
        return text`
            Reset your password

            Somebody asked to reset the password of your account. Choose a new one with this link:

            ${ this.props.resetUrl }

            The link works once, for ${ ExpiryPhrase.until(this.props.expiresAt) }. If you did not ask for it, you can ignore this email.
        `;
    }
}
```

Its HTML body is a [mail view](../mail/mail-views.md), `ResetPasswordMailView`, which extends `MailView` from `voltis/mail`. `ExpiryPhrase` is the kit's own helper, which turns `expiresAt` into words such as *10 minutes*.

The auth bases extend the framework's `MailMessage` directly, not your app's shared `MailMessage`, since each fixes its props. Everything else a mail class can do, `from()`, `replyTo()`, `headers()` and the rest, works as usual ([Mail classes](../mail/mail-classes.md)).

---

## How a mail is sent

Each auth email is sent one of these ways, set by `auth.mail` in `config/auth.ts` and the queue connection it uses:

| Set up as | How the mail is sent | What it means for the request |
|---|---|---|
| `queued: true`, on a queue connection with workers | A queue worker sends it, by a job | The request answers at once |
| `queued: true`, on the `sync` connection | The job runs inside the request | The request waits for the mail server |
| `queued: false` | It is sent inside the request, with no job | The request waits for the mail server |

`auth.mail.connection` and `auth.mail.queue` choose where the job goes, `null` taking the defaults of `config/queue.ts`. A worker started for other queues does not serve that one: start one that does.

**In production, send auth mail by a worker.** A request that waits for the mail server takes longer when the address has an account, since only then is a mail sent, so the time a reset request takes would say whether an address is registered. The server warns as it starts, in production, when a reset link or a magic link would be sent inside the request.

### The job

The job carries the kind of email and the user's id, and for a notice of a changed address, both addresses and the time of the change. It never carries a token, a code or a link: the worker makes them as it sends the mail, so nothing secret is ever written to the queue.

It runs once. A mail that could not be sent is recorded in the failed jobs table and not tried again, so nobody gets an email twice; the person asks for another. A link whose email could not be sent is deleted, and a code's row is kept with no code, which a page reads as `send-failed` ([Email verification](./email-verification.md#emailverificationcodestatususer)).

### When a send fails

A call that answers the same for every address, `Passwords.sendResetLink()` and `MagicLinks.send()`, answers the same when the mail could not be sent, and logs the failure on the `Auth` channel. The calls that answer what they did, `EmailVerification.send()`, `Passwords.sendFirstPasswordLink()` and the change of address, answer `send-failed` when the mail was sent inside the call, with the `error` for the log.

### Inside a database transaction

- **Queued,** the job follows the queue's own rule: it joins the transaction or waits for its COMMIT, and a rollback drops it, so no mail goes out for work that was undone. On the `sync` connection it runs at the COMMIT.
- **Not queued,** the call is refused with `AuthInTransactionError`, naming `auth.mail.queued`, since a sent email cannot be taken back by a rollback.

---

## In development

A new app's mailer is `log`, which sends nothing and writes each email to the log, on the `Mail` channel: the code or the link is in the terminal running `bun run dev`, and in `storage/logs/app.log`. The mailer is chosen by `MAIL_MAILER`, so development stays on `log` while production sets a real one ([Mail configuration](../mail/configuration.md)).

An auth email's sender is `mail.from`, `MAIL_FROM_ADDRESS`, unless its class gives `from()`. The server warns as it starts when an app that sends auth mail has no default sender.

### Previewing one

A mail class makes no link and no code itself: it writes what it is handed. So a preview of an auth email, for a page that shows it while you design it, holds whatever you hand it, and no link that works:

```typescript
// modules/Users/Interface/Controllers/MailPreviewController.ts
import { Mail } from 'voltis/mail';
import { Clock, Duration } from 'voltis/datetime';
import { Context, Controller, HttpResponse, bindController } from 'voltis/http';

import { ResetPasswordMail } from '@modules/Users/Application/Mail/ResetPasswordMail';

export class MailPreviewControllerDefinition extends Controller
{
    public async resetPassword(context: Context): Promise<HttpResponse>
    {
        const preview = await Mail.to('ada@example.com').preview(ResetPasswordMail, {
            resetUrl: 'https://example.com/reset-password?token=preview',
            expiresAt: Clock.now().plus(Duration.ofMinutes(10)),
        });

        return context.response.html(preview.html ?? '');
    }
}

export const MailPreviewController = bindController(MailPreviewControllerDefinition);
```

Answer a preview page in development only, and show its HTML in a frame with the content security policy [Previewing mail](../mail/previewing-mail.md) gives one.

---

## Related

- [Mail classes](../mail/mail-classes.md) — what every mail class can do.
- [Queueing mail](../mail/queueing-mail.md) — the queue a job goes through, and its workers.
- [Setting up](./setting-up.md) — naming your classes in `Auth.configure()`.
- [Passwords](./passwords.md), [Email verification](./email-verification.md), [Magic links](./magic-links.md), [Changing an email address](./changing-an-email-address.md) — what sends each email.
- [Going to production](./going-to-production.md) — a real mailer, a sender on your own domain, and workers.
