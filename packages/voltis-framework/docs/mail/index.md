# Mail

The Mail module sends email from your app: a password reset, a receipt, a reminder. You describe each kind of email once, as a mail class with a subject and its bodies, and send it to an address with one call, now or from a queue worker.

```typescript
import { Mail } from 'voltis/mail';

await Mail.to('ops@example.com').send({
    subject: 'Disk nearly full',
    text: 'The disk on web-1 is 91% full.',
});
```

---

## At a glance

| You want to | Write |
|---|---|
| Send a mail now | `await mail.to(user.email).send(WelcomeMail, { name: user.name })` |
| Send it from a queue worker | `await mail.to(user.email).queue(WelcomeMail, { name: user.name })` |
| Send a short mail with no class | `await mail.to('ops@example.com').send({ subject, text })` |
| Copy someone in, or set the reply address | `.cc(...)`, `.bcc(...)`, `.replyTo(...)` before `send()` |
| Send through another mailer | `mail.mailer('marketing').to(...).send(...)` |
| Write the HTML body | a mail view, `class WelcomeMailView extends MailView<Props>` |
| Write the plain-text body | `text\`...\`` in the mail class's `text()` |
| Attach a file | `MailAttachment.fromPath('storage/invoices/0042.pdf')` in `attachments()` |
| Put an image inside the email | `this.embed('public/img/logo.png')` in a mail view |
| Look at a mail without sending it | `await mail.to(...).preview(WelcomeMail, props)` |
| Hear that a mail was sent, or failed | listen to `MailSentEvent` or `MailFailedEvent` |
| Keep a record of what was sent | `MAIL_HISTORY_ENABLED=true`, then `bun voltis mail:install-table` |

`mail` above is an injected `MailManager`. Route closures and controllers can use the `Mail` facade in its place, with the same methods ([Sending mail](./sending-mail.md)).

---

## A quick tour

A mail class describes one kind of email. Its data arrives as `this.props`:

```typescript
// modules/Accounts/Application/Mail/WelcomeMail.ts
import { text } from 'voltis/mail';

import { MailMessage } from '@shared/Application/Mail/MailMessage';
import { WelcomeMailView } from '@modules/Accounts/Application/Mail/Views/WelcomeMailView';

type WelcomeMailProps = {
    readonly name: string;
};

export class WelcomeMail extends MailMessage<WelcomeMailProps>
{
    public override subject(): string
    {
        return `Welcome, ${ this.props.name }`;
    }

    public override html(): WelcomeMailView
    {
        return new WelcomeMailView({ name: this.props.name, accountUrl: this.url('/account') });
    }

    public override text(): string
    {
        return text`
            Welcome, ${ this.props.name }.

            Your account is ready: ${ this.url('/account') }
        `;
    }
}
```

Its HTML body is a mail view, written with the `html` tag as a page's view is:

```typescript
// modules/Accounts/Application/Mail/Views/WelcomeMailView.ts
import { MailView } from 'voltis/mail';
import { html } from 'voltis/view';
import type { Template } from 'voltis/view';

type WelcomeMailViewProps = {
    readonly name: string;
    readonly accountUrl: string;
};

export class WelcomeMailView extends MailView<WelcomeMailViewProps>
{
    public render(): Template
    {
        return html`
            <h1>Welcome, ${ this.props.name }</h1>
            <p>Your account is ready.</p>
            <p><a href="${ this.props.accountUrl }">Go to your account</a></p>
        `;
    }
}
```

A listener sends it through an injected `MailManager`, when the Auth module reports a new user with its `UserCreatedEvent` ([Auth events](../auth/events.md)):

```typescript
// modules/Accounts/Application/Listeners/SendWelcomeMail.ts
import type { UserCreatedEvent } from 'voltis/auth';
import { MailManager } from 'voltis/mail';

import { Listener } from '@shared/Application/Listeners/Listener';
import type { UserContactReadModelInterface } from '@modules/Accounts/Application/Contracts/UserContactReadModelInterface';
import { WelcomeMail } from '@modules/Accounts/Application/Mail/WelcomeMail';

export class SendWelcomeMail extends Listener
{
    public constructor(
        private readonly contacts: UserContactReadModelInterface,
        private readonly mail: MailManager
    )
    {
        super();
    }

    public async handle(event: UserCreatedEvent): Promise<void>
    {
        const contact = await this.contacts.forUser(event.userId);

        await this.mail.to(contact.email).queue(WelcomeMail, { name: contact.name });
    }
}
```

`queue()` hands the mail to a queue worker, so the request does not wait for the mail server. `send()` sends it at once and resolves once the mail server has accepted it.

---

## Mail in a new app

A new app sends no mail. Its default mailer is `log`, which writes each mail to the app's log, links included, and sends nothing, so you can follow a link in a mail straight from the log while you build. A new app also queues on the `sync` connection, so `queue()` sends at once there.

---

## Sending through a provider

Voltis has two mailers: `smtp`, which sends through a mail server, and `log`. There is no mailer for a provider's own API yet, and you do not need one to go live: nearly every mail provider can be reached over SMTP, with a host, a port, a username and a password or API key. Set them in `.env` and switch the default mailer to `smtp`:

```bash
MAIL_MAILER=smtp
MAIL_HOST=smtp.your-provider.example
MAIL_PORT=587
MAIL_USERNAME=your-username
MAIL_PASSWORD=your-password-or-api-key
MAIL_ENCRYPTION=starttls
MAIL_FROM_ADDRESS=hello@your-domain.example
```

[Configuration](./configuration.md) has a worked example for one provider, and a table of where each value goes for any other. [Going to production](./going-to-production.md) lists what else to do before real mail goes out, such as the sending domain's DNS records.

---

## What it guarantees

- **A value can never add a header or a recipient.** A line break in a subject or a name becomes a space, and a header value holding one is refused. See [Mail classes](./mail-classes.md).
- **Every value in a mail view is escaped,** as in a page's view, and an address written from a value must be a full URL, since an inbox has no page to read a path against. The link helpers always build one. See [Mail views](./mail-views.md).
- **A `send()` inside a database transaction is refused,** since the mail would go whatever the transaction did next. A queued mail exists only if the transaction stands. See [Mail and transactions](./mail-and-transactions.md), which also covers the one transaction a send cannot see.
- **A queued mail is sent at most once by default.** It gets one attempt, and retries are yours to turn on. See [Queueing mail](./queueing-mail.md).
- **A failed mail is reported.** `send()` throws when the mail was not sent. A queued mail that will not be tried again, after its last attempt or at once when the server refuses it for good, goes to the failed jobs table, with a `MailFailedEvent` and, when the history is on, a row in it. See [Mail events](./events.md).
- **The connection to the mail server is encrypted by default,** and an encrypted connection always checks the server's certificate. See [Configuration](./configuration.md).

---

## Where the files live

```tree
shared/
  Application/
    Mail/
      MailMessage.ts            ← the app's base for mail classes
      Views/
        Layouts/MailLayout.ts   ← layouts several modules use
        Components/MailButton.ts
modules/Accounts/
  Application/
    Mail/
      WelcomeMail.ts            ← mail classes, named <Name>Mail
      Views/
        WelcomeMailView.ts      ← mail views, named <Name>MailView
config/
  mail.ts                       ← the mailers, the sender, the queue and the history
```

Mail is sent from handlers, listeners and jobs, which live in the Application layer and cannot import `Interface/`, so a module's mail classes and mail views sit under `Application/`. `voltis/mail` exports the facade, `MailManager`, the two bases, the `text` tag, `MailAttachment`, the events, the errors and the types they are written against.

---

## Not here yet, but planned

- **Mailers for providers' own APIs.** Send through the provider's SMTP server today ([Configuration](./configuration.md)).
- **`Mail.fake()` and other test helpers.** Use `preview()` and the `log` mailer today ([Testing](./testing.md)).
- **CSS inlining.** Write the styles that must hold in `style` attributes today ([Designing an email](./designing-an-email.md)).
- **A plain-text body made from the HTML.** Write `text()` yourself today ([Mail classes](./mail-classes.md)).
- **Attachments from a storage disk.** Read the file's bytes yourself and attach them with `MailAttachment.fromBytes()` ([Attachments and images](./attachments-and-images.md)).
- **A `create:mail` generator.** Write the mail class and its view by hand.
- **More SMTP settings:** the connection pool's limits, a certificate authority of your own, and client certificates.
- **A page of the framework's own that shows the mail an app has sent.** Build a page of your own with `preview()` ([Previewing mail](./previewing-mail.md)).

---

## Reading order

1. [Sending mail](./sending-mail.md) — the call that sends a mail, recipients, and what a send resolves with or throws.
2. [Mail classes](./mail-classes.md) — writing one kind of email: its props, its bodies, its sender and headers.
3. [Mail views](./mail-views.md) — the HTML body: layouts, components, links, styles and images.
4. [Designing an email](./designing-an-email.md) — what holds up in mail clients, with a worked layout.
5. [Attachments and images](./attachments-and-images.md) — files a mail carries, and where they are read from.
6. [Queueing mail](./queueing-mail.md) — sending from a queue worker, retries, and refusals.
7. [Mail and transactions](./mail-and-transactions.md) — mail beside database transactions.
8. [Mail events](./events.md) — `MailSentEvent` and `MailFailedEvent`.
9. [The mail history](./mail-history.md) — the record of what was sent.
10. [Previewing mail](./previewing-mail.md) — looking at a mail without sending it.
11. [Configuration](./configuration.md) — `config/mail.ts`, the mailers and a provider's SMTP details.
12. [Going to production](./going-to-production.md) — what to do before real mail goes out.
13. [Testing](./testing.md) — testing code that sends mail, today.
14. [Errors](./errors.md) — the `MailError` family and what each error means.
