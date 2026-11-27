# Events

The Mail module tells the rest of the app what became of each mail with its events, from `voltis/mail`: `MailSentEvent` once a mailer has taken a mail, and `MailFailedEvent` once a mail will not be sent. A module listens to them in its `events()` hook, as it does to any event.

```typescript
// modules/Support/SupportModule.ts
import { Module } from 'voltis/system';
import type { ServiceContainer } from 'voltis/container';
import type { EventRegistrar } from 'voltis/events';
import { MailFailedEvent } from 'voltis/mail';
import { AlertOnFailedMail } from '@modules/Support/Application/Listeners/AlertOnFailedMail';

export class SupportModule extends Module
{
    public register(_container: ServiceContainer): void
    {
    }

    public override events(events: EventRegistrar): void
    {
        events.listen(MailFailedEvent, AlertOnFailedMail);
    }
}
```

```typescript
// modules/Support/Application/Listeners/AlertOnFailedMail.ts
import { log } from 'voltis/logging';
import { MailFailureReason } from 'voltis/mail';
import type { MailFailedEvent } from 'voltis/mail';
import { Listener } from '@shared/Application/Listeners/Listener';

export class AlertOnFailedMail extends Listener
{
    public handle(event: MailFailedEvent): void
    {
        // A refused recipient will be refused again: there is nothing to retry.
        if (event.reason === MailFailureReason.Rejected)
        {
            log().warn('A mail was refused by the mail server.', {
                messageId: event.messageId,
                mailClass: event.mailClass,
                recipients: event.recipients.to.map((recipient) => recipient.address),
            });

            return;
        }

        log().error('A mail could not be sent.', {
            messageId: event.messageId,
            reason: event.reason,
            error: event.errorMessage,
        });
    }
}
```

---

## What each event carries

Neither carries a body: a body holds links that sign someone in or reset a password, which do not belong in a listener or a log.

| Field | `MailSentEvent` | `MailFailedEvent` |
|---|---|---|
| `messageId` | The mail's id, with its angle brackets, as its `Message-ID` header carries it | The same |
| `mailer` | The mailer it was sent through, by its name in `config/mail.ts` | The mailer it was to be sent through |
| `mailClass` | The mail class's name, or `null` for an inline mail | The same |
| `recipients` | `{ to, cc, bcc }`, each a list of `{ address, name }`, with `name` `null` where there is none | The same |
| `subject` | The subject | The subject, or `null` when the mail was never built: always for a queued mail, and for a `send()` whose mail could not be built |
| `reason` | | Why the mail was not sent, below |
| `errorMessage` | | The failure's own message, on one line and cut to 500 UTF-16 code units, never between the two halves of one character |

`recipients` is typed `MailRecipientLists`, and `reason` is typed `MailFailureReason`, both from `voltis/mail`, which also exports `MailFailureReason`'s values to compare against.

---

## Why a mail failed

| `reason` | What it means | What an app might do |
|---|---|---|
| `rejected` | The mail server judged the mail and refused it: it refused every recipient, or the message itself | Nothing will change on its own for a permanent refusal. Mark the address as bad, or tell someone |
| `transport` | The mail could not be handed to the mail server: the connection, the encryption, the login or a wait failed | Check the mailer's settings and the provider. The same mail may be accepted later |
| `outcome-unknown` | The queue worker sending the mail was lost while it was sending, or the attempt sending it passed its timeout. The mail may have arrived | Do not send it again blindly: a second send may be a second copy |
| `error` | Anything else, such as a mistake in the mail class, a view that could not render, or a file it attaches that is not there | Fix the code or the file. `errorMessage` names what went wrong |

For an attempt that passed its timeout, `errorMessage` is the module's own words, not the queue's:

```
Whether the mail was sent is not known: the attempt sending it passed its timeout of 300000ms before it finished, and the mail server may already have taken the mail.
```

A queued mail refused only for now, such as by a server that greylists, is retried while it has attempts left, and reports nothing until it is sent or will not be tried again ([Queueing mail — Retries](./queueing-mail.md#retries)).

---

## When each is dispatched

**For a `send()`:**

- `MailSentEvent`, once the mailer has taken the mail: a mail server accepted it for at least one recipient, or the `log` mailer wrote it to the log. It is dispatched before `send()` resolves.
- `MailFailedEvent`, once the mail could not be built or the mailer could not send it. It is dispatched before `send()` throws.

**For a queued mail:**

- `MailSentEvent`, in the queue worker, once the mailer has taken the mail.
- `MailFailedEvent`, in the queue worker, once the mail will not be tried again: its last attempt failed, the mail server refused it for good, or the worker sending it was lost and it will not run again. An attempt that will be tried again dispatches nothing.

On a `sync` queue connection the worker is the process that called `queue()`, so the events are dispatched there: outside a transaction, before `queue()` returns or throws, and inside one, once the COMMIT stands.

`send()` and the worker wait for the listeners, since a framework event's listeners are awaited, so a slow listener holds a `send()` up. A listener with slow work of its own queues a job.

---

## Calls that dispatch nothing

- **A call refused before its mail is built** dispatches nothing: a `send()` inside a transaction, a send, a queueing or a preview once the Mail module has closed its connections late in shutdown, a mail class that is not one, props `queue()` cannot store, an option out of its domain. Each throws at the call, and the call is all there is to report.
- **A queued mail's attempt that will be tried again** dispatches nothing. Only the outcome is reported, once.
- **`preview()`** builds a mail and sends nothing, so it dispatches nothing.
- **Nothing is dispatched inside a transaction that is still open.** A `send()` there is refused, and a queued mail is sent by a job that runs in a clean context of its own.

---

## A failure can be reported twice

A queued mail's `MailFailedEvent` is dispatched from the delivery job's `failed()` hook, which can run twice: the worker that ran it can be lost before it moved the job to the failed jobs table, and the worker that takes the job up then reports it again ([Failures and retries — It can run more than once](../queue/failures-and-retries.md#it-can-run-more-than-once)). A mail with retries that a lost worker had already sent can be sent again, and dispatch `MailSentEvent` twice.

Both events carry the same `messageId` each time, so write a listener to be safe to run twice for one message id: keyed by it, it records nothing new the second time.

---

## The mail class, when there is no subject

The queue keeps a queued mail's class and its props, never the email they make, so a queued mail's `MailFailedEvent` has no subject. `mailClass` says which mail it was:

```typescript
// Illustrative — in a listener
const description = event.subject ?? `a ${ event.mailClass ?? 'inline' } mail`;
```

A `send()` that fails after its mail was built, at the mail server, has its subject. One that fails while the mail is being built, such as at a file that is not there, has none.

---

## Where a listener runs

- **For a `send()`,** in the scope of the code that called it: the same request, the same command run or the same job attempt. A listener there reads what that scope reads.
- **For a queued mail's `MailSentEvent`,** in the delivery job's attempt, which is a request scope of its own in the worker ([Where jobs run](../queue/where-jobs-run.md)).
- **For a queued mail's `MailFailedEvent`,** in the delivery job's `failed()` hook, which runs in a request scope of its own.

So a listener for a queued mail runs in the worker's process, on the worker's host, with nothing of the request that queued the mail.

---

## Framework events

`MailSentEvent` and `MailFailedEvent` extend `FrameworkEvent`, so the rules for every framework event hold ([Dispatching — Framework events](../events/dispatching.md#framework-events)):

- **An app listens to one, and never dispatches one.** `dispatch()`, a commit's declared events and a publication all refuse one, so a listener can rely on what it reports.
- **A queued listener registered for one fails the boot.** A listener that needs slow work runs in-process and queues a job.
- **A listener that fails is logged on the `Events` channel and changes nothing.** The mail was sent, or was not, either way. The listeners registered after it do not run for that event.

---

## The history and the event

When [the mail history](./mail-history.md) is on, its row for the outcome is written first, then the event is dispatched, so a listener that reads the history finds the row. A row that cannot be written is logged, and the event still goes out.

---

## A listener that sends mail

A listener can send a mail of its own, such as an alert to the support team when a mail fails. That alert can fail too, and set off the same listener again. Guard the listener, for instance by alerting about no failure of the alert's own class:

```typescript
// Illustrative — in a listener of MailFailedEvent that sends an alert
if (event.mailClass === 'SupportAlertMail')
{
    return;
}
```

---

## In the example app

The example app's `RecordMailOutcome` (`modules/Activity/Application/Listeners/`) is a subscriber that hears both events and records each mail's outcome, keyed by its message id, in the Activity module's log, which `GET /activity` shows.

---

## Related

- [Sending mail](./sending-mail.md) — `send()`, which dispatches before it resolves or throws.
- [Queueing mail](./queueing-mail.md) — retries, the outcome a worker reports, and `outcome-unknown`.
- [The mail history](./mail-history.md) — the row written for each outcome before its event.
- [Registering](../events/registering.md) — the `events()` hook a listener is registered in.
- [Dispatching — Framework events](../events/dispatching.md#framework-events) — what every framework event's listener can rely on.
- [Framework events](../events/framework-events.md) — every framework event, the mail's and the session's, in one list.
- [Errors](./errors.md) — the errors a failed mail's `errorMessage` comes from.
