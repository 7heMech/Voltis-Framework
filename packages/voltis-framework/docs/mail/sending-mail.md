# Sending mail

A mail is sent with one call: name who it is to, then send a mail class with its props, or a mail written in place. This page covers that call: who a mail goes to, which mailer sends it, what the call gives back, and where it can be made from.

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

        await this.mail.to(contact.email).send(WelcomeMail, { name: contact.name });
    }
}
```

`send()` names the mail class and passes its props, and the compiler checks the props against the class's own type. The framework then builds the mail class, with any dependencies its constructor takes, calls its methods for the subject and the bodies, checks what they return, and hands the finished email to the default mailer. The call resolves once the mail server has accepted the mail, and throws when it was not sent. The request that created the user waits for that, which is why most mail is queued instead ([Queueing mail](./queueing-mail.md)).

A fresh app's default mailer is `log`, which writes each mail to the app's log files and sends nothing, so the code above works before any mail server is set up. [Configuration](./configuration.md) covers pointing the app at a real one.

[Mail classes](./mail-classes.md) covers writing `WelcomeMail` itself.

---

## A mail written in place

A short mail that needs no class of its own is written as an object, with a subject and at least one body:

```typescript
// modules/Support/Interface/Controllers/SupportController.ts, in an action
await Mail.to('support@example.com').send({
    subject: 'A visitor asked for help',
    text: 'Someone asked for help from the contact page.',
});
```

An inline mail takes the keys a mail class has methods for: `subject`, `text`, `html` (a mail view or an `html` template), `from`, `replyTo`, `headers` and `attachments`. Anything with more than a line or two of content, or that is sent from more than one place, is clearer as a mail class.

An inline mail can be queued only when it has a text body and no HTML body or attachments, since the queue stores what it is given, and an HTML body and attachments are built from a class ([Queueing mail](./queueing-mail.md)).

---

## Who a mail goes to

```typescript
const sent = await this.mail
    .to({ address: 'ada@example.com', name: 'Ada Lovelace' })
    .cc('accounts@example.com')
    .bcc(['audit@example.com', 'archive@example.com'])
    .replyTo('support@example.com')
    .send(DiskSpaceMail, { host: 'web-1', percentUsed: 91 });
```

- **An address** is a string, or an `{ address, name }` object when a name should show beside it. `to()`, `cc()`, `bcc()` and `replyTo()` each take one address or an array of them.
- **`to()` and `cc()`** name recipients every recipient can see. **`bcc()`** names recipients no other recipient can see.
- **One call sends one email,** to everyone it names. To send each person an email of their own, call `send()` once for each.
- **`to()` can be called again** on the same chain to add more recipients.
- **`replyTo()`** says where a reply goes. **`from()`** names the sender for this one mail. Both win over the mail class's own `from()` and `replyTo()`, and `from()` wins over the sender `config/mail.ts` names ([Mail classes](./mail-classes.md#who-it-is-from-and-where-replies-go)).

Each address is checked on the line that names it, so a bad one is refused there, with an `InvalidMailAddressError`, before anything is built.

---

## What `send()` gives back

`send()` resolves with what the mail server made of the mail:

| Field | What it holds |
| --- | --- |
| `messageId` | The email's `Message-ID`, with its angle brackets, such as `<6f1c2b8e-…@example.com>`. The framework makes it before the mail is built, and the same id is on the mail's events and its mail history row. |
| `accepted` | The addresses the server took the mail for. |
| `rejected` | The addresses the server refused, when it took the mail for the others. |
| `providerMessageId` | The id a mail provider's API gave the mail. Always `null` from the `smtp` and `log` mailers, which have none. |

When the mail was not sent, `send()` throws, and the error says why:

- **`MailTransportError`:** the mail server could not be reached, refused the login, did not answer in time, or the connection closed during the send. The server made no judgement of the mail, so the same mail may go through later.
- **`MailRejectedError`:** the server was reached and refused the mail: it accepted none of the recipients, or refused the message itself. `isPermanent` says whether it would refuse the same mail again.
- **`MailContentError`, `InvalidMailClassError` and the other errors of the mail's own content:** the mail could not be built, so nothing was handed to a mailer.

[Errors](./errors.md) lists each one, with its message and what to change.

A mail that was sent dispatches `MailSentEvent`, and one that failed once its building had begun dispatches `MailFailedEvent` ([Events](./events.md)). With the mail history on, each also writes a row ([The mail history](./mail-history.md)). A mail refused before it was built, such as an unknown mailer, an address that cannot be used or a class that cannot be sent, dispatches nothing and writes no row.

---

## Sending through another mailer

A send goes through the default mailer, `mail.default` in `config/mail.ts`. `mailer()` picks another one by the name `config/mail.ts` declares it under:

```typescript
await this.mail.mailer('smtp').to('ops@example.com').send(HealthCheckMail);
```

A name `config/mail.ts` does not declare throws `UnknownMailerError`, which lists the names it does declare.

---

## Sending now, or queueing

`send()` sends the mail before it resolves, so the code that calls it waits for the mail server. `queue()` takes the same arguments and stores the mail for a queue worker to send, so the code that queues it does not wait:

```typescript
await this.mail.to(contact.email).queue(WelcomeMail, { name: contact.name });
```

Queue a mail when the caller should not wait for the mail server, when the mail must survive a mail server that is down for a while (a queued mail can be given more than one attempt), and always inside a database transaction. [Queueing mail](./queueing-mail.md) covers it.

---

## Reaching the mailer

The same sends can be reached in more than one way, and each reaches the same `MailManager`:

| Where the code is | Use | Example |
| --- | --- | --- |
| A handler, a service, a listener, a job or a command | `MailManager`, injected through the constructor | `this.mail.to(email).send(WelcomeMail, props)` |
| A controller or a route closure | The `Mail` facade from `voltis/mail` | `Mail.to(email).send(WelcomeMail, props)` |
| An expression where a function reads better | The `mail()` helper from `voltis/mail` | `mail().to(email).send(WelcomeMail, props)` |

Code in the application layer injects `MailManager`, so its dependency on mail is in its constructor and a test can see it. Name the field `mail`, as the examples on these pages do. The facade is for the interface layer, where code is often a closure with no constructor ([Facades and helpers](../core-concepts/facades-and-helpers.md)).

---

## Where a mail can be sent from

A mail can be sent from any code the framework runs: a request, a console command, a queued job, a listener, and work run with `container.runInScope()` ([Facades and helpers — out-of-band work](../core-concepts/facades-and-helpers.md#out-of-band-work-containerruninscope)). The mail class is built in the scope of the code that sends it, so a request-scoped service its constructor takes is that request's own.

A send is refused, before any of the mail's own code runs, in these cases:

- **Inside a database transaction,** with `MailInTransactionError`. A mail that has been sent cannot be taken back if the transaction rolls back, so it is queued inside the transaction, or sent once the transaction has committed. [Mail and transactions](./mail-and-transactions.md) covers each case.
- **From work that outlived its request,** such as a promise started in a request and left running after its response was sent, with `RequestScopeEndedError` from `voltis/container`. What the mail class would be built from has gone with the request.
- **Once the Mail module has shut down,** with `MailClosedError`. It closes its connections to the mail server in its own shutdown hook, after the HTTP server, the queue and the database have stopped, so a send made after that has nowhere to go. A send made earlier in the shutdown, such as by a request the server is still finishing, goes out.

A refused call dispatches no event and writes no history row.

---

## When the server refuses some recipients

A mail server can take a mail for some recipients and refuse it for others, such as an address on its own domain that does not exist. The mail was still sent to the others, so `send()` resolves, with the refused addresses in `rejected`, and the `Mail` log channel records a warning:

```
A mail was sent, but the mail server refused some of its recipients. The others were sent it.
```

When the server refuses every recipient, nothing was sent, and `send()` throws `MailRejectedError`.

---

## How an address is checked

- **White space around an address is removed,** and the address must then be shaped like an email address (`name@domain`), with no space and no line break in it.
- **Only ASCII addresses are accepted.** An address holding a character outside ASCII, such as an accented letter, needs an extension of SMTP that not every mail server speaks, so it is refused.
- **An address is at most 254 bytes,** the longest a mail server takes.
- **A name is made safe for the email's header:** a line break or control character in it becomes a space, invisible characters that change the direction of text are removed, and a name left empty is dropped.

The shape is the one the Validation module's `email` rule checks, so an address a form validated with that rule has the shape a mail takes. A refused address is never repeated in the error's message, since it is often a visitor's: `InvalidMailAddressError.invalidAddress` carries it for code that needs it.

---

## The types these calls use

Every type is exported from `voltis/mail`, for code that passes a send's parts around:

| Type | What it is |
| --- | --- |
| `PendingMail` | What `to()` returns: the recipients, sender and reply address so far, and `send()`, `queue()` and `preview()`. Code is handed one, and never builds one |
| `Mailer` | What `mailer(name)` returns: one mailer, with its `name` and `to()` |
| `InlineMail` | A mail written in place: `subject`, and `text`, `html`, `from`, `replyTo`, `headers` and `attachments` |
| `SentMail` | What `send()` resolves with: `messageId`, `accepted`, `rejected`, and `providerMessageId`, the mail server's own id for the mail when it gave one |
| `MailAddressInput` | An address as a call takes it: a string, or `{ address, name }` |
| `MailAddress` | An address as the framework hands it back: `{ address, name }`, with `name` `null` when there is none |
| `MailRecipients` | One address, or an array of them, as `to()`, `cc()`, `bcc()` and `replyTo()` take |
| `MailHeaders` | The headers a mail adds, as an object of names and values |
| `MailHtmlBody` | An HTML body: a mail view, or an `html` template |
| `MailQueueOptions` | What `queue()` takes after the mail ([Queueing mail](./queueing-mail.md)) |

---

## What to watch

- **`send()` never retries.** It makes one attempt, and a failure throws to the caller. A mail that should be tried again is queued with more than one attempt ([Queueing mail](./queueing-mail.md)).
- **A mail built with `new` is refused.** The framework builds a mail class itself, so that it can be given its dependencies and its link helpers: pass the class and its props, as in `send(WelcomeMail, { name })`.
- **A slow mail server holds up the caller.** A `send()` in a request waits for the server before the response goes. A mail a visitor does not need to wait for is queued.

---

## Related

- [Mail classes](./mail-classes.md) — writing the class `send()` names: its subject, bodies, sender and headers.
- [Mail views](./mail-views.md) — the HTML body a mail class returns.
- [Queueing mail](./queueing-mail.md) — `queue()`, its options, and retries.
- [Mail and transactions](./mail-and-transactions.md) — why `send()` is refused inside a transaction, and what to do instead.
- [Events](./events.md) — `MailSentEvent` and `MailFailedEvent`, which a send dispatches once its mail has begun to be built.
- [Errors](./errors.md) — every error a send can throw, with its message.
