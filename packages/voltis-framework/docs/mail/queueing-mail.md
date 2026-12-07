# Queueing mail

`queue()` takes what `send()` takes and hands the mail to the queue, so a queue worker builds and sends it and the request does not wait for the mail server. It is the call to use for most mail an app sends: a welcome, a receipt, a reminder.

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

        // send() would wait for the mail server. queue() stores the mail, and a worker sends it.
        await this.mail.to(contact.email).queue(WelcomeMail, { name: contact.name });
    }
}
```

`queue()` resolves with nothing once the mail is stored, or, inside a transaction that the queue cannot join, once the mail is held to be stored at the COMMIT ([Mail and transactions](./mail-and-transactions.md)). Only `send()` resolves with what the mail server answered.

---

## What changes when a mail is queued

- **The queue stores the mail class and its props,** never the email they make. An inline mail is stored as its subject, its text and its headers.
- **A queue worker builds the mail when it sends it.** It builds the mail class in the attempt's own request scope, with its constructor's dependencies, renders its view, reads its files and hands it to the mailer. A mail class can therefore inject what it needs, and the request that queued it holds nothing open.
- **Links are built when the mail is sent,** so a signed link is never stored in the queue's tables, and a temporary link's time starts at sending, not at queueing.
- **The props must be plain data,** since the queue stores them ([What can be queued](#what-can-be-queued)).
- **A failure is not thrown to the code that queued the mail.** It is reported where it happens, in the worker: by [`MailFailedEvent`](./events.md), in [the mail history](./mail-history.md) when it is on, in the failed jobs table and in the worker's log.

### On a fresh app, `queue()` sends at once

A new app's queue connection is `sync` (`QUEUE_CONNECTION=sync`), which has no worker: it runs each job inside the call that queues it ([Connections and drivers — The `sync` driver](../queue/connections-and-drivers.md#the-sync-driver)). On it, outside a transaction, `queue()`:

- **sends the mail before it returns,** in the same process, though the mail is still built in a request scope of its own, as a worker would build it;
- **throws when the mail is not sent,** with the mail's own error, after the failure has been reported;
- **gives the mail one attempt,** whatever it asked for, since the caller is waiting;
- **does not wait for a `delay`,** and logs a warning on the `Queue` channel that the job ran at once.

Inside a transaction, a `sync` connection never joins it, so `queue()` returns at once and the mail is sent once the COMMIT stands. A failure then is reported as any failed mail is, and cannot reach the code that queued it, which has moved on ([Mail and transactions](./mail-and-transactions.md)).

So mail works in development with no worker running. To have a worker send mail, give the app a `database` queue connection, install its tables with `bun voltis queue:install-tables` and run `bun voltis queue:work` ([Workers](../queue/workers.md)).

---

## Options

A mail's queue options come from the call, from statics its class declares, and from the `queue` block of `config/mail.ts`:

```typescript
// modules/Billing/Application/Mail/InvoiceMail.ts
import { Duration } from 'voltis/datetime';
import { Backoff } from 'voltis/job';
import { text } from 'voltis/mail';
import { MailMessage } from '@shared/Application/Mail/MailMessage';

type InvoiceMailProps = {
    readonly invoiceNumber: string;
};

export class InvoiceMail extends MailMessage<InvoiceMailProps>
{
    public static override readonly maxAttempts = 3;
    public static override readonly backoff = Backoff.fixed(Duration.ofMinutes(5));
    public static override readonly timeout = Duration.ofMinutes(2);

    public override subject(): string
    {
        return `Invoice ${ this.props.invoiceNumber }`;
    }

    public override text(): string
    {
        return text`
            Your invoice ${ this.props.invoiceNumber } is ready.
        `;
    }
}
```

```typescript
// Illustrative — inside a handler that injects MailManager
await this.mail.to(customer.email).queue(InvoiceMail, { invoiceNumber: invoice.number }, {
    delay: Duration.ofMinutes(10),
});
```

Each option is taken from the first of these that gives it:

| Option | What it sets | Taken from, in order |
|---|---|---|
| `delay` | How long the mail waits before it can be sent | The call, then the class. `config/mail.ts` has no `delay` |
| `queue` | The queue the mail goes on | The call, the class, `mail.queue.queue`, then `defaultQueue` in `config/queue.ts` |
| `connection` | The queue connection it goes on, by its name in `config/queue.ts`. A name it does not declare is refused at the call ([`InvalidMailQueueOptionError`](./errors.md#invalidmailqueueoptionerror)), and in `mail.queue.connection` at boot | The call, the class, `mail.queue.connection`, then `default` in `config/queue.ts` |
| `maxAttempts` | How many attempts it gets | The call, the class, then `mail.queue.maxAttempts`, which is 1 when left out. `config/queue.ts`'s `jobs.maxAttempts` does not apply to mail |
| `backoff` | How long it waits between attempts | The call, the class, `mail.queue.backoff`, then `jobs.backoff` in `config/queue.ts` |
| `timeout` | How long one attempt may run, or `null` for no limit | The class alone, then `jobs.timeout` in `config/queue.ts` (5 minutes in a new app) |

The call's options are typed as `MailQueueOptions`, from `voltis/mail`. A call that passes any other option, such as `timeout`, is refused. Each value is checked when `queue()` is called, by the queue's own rules, and a refusal names the mail, the option, and whether the value is its class's:

```
The mail 'InvoiceMail' cannot be queued: its 'maxAttempts' option (declared on its class) must be a whole number from 1 to 2147483646.
```

A `connection` name that `config/queue.ts` does not declare passes these checks, which look only at the name's shape, and is refused by the queue as it looks the connection up, still inside the call. That refusal is given back as `InvalidMailQueueOptionError` too, naming the mail and the connections that are declared, with the queue's [`UnknownQueueConnectionError`](../queue/errors.md#unknownqueueconnectionerror) as its `cause`.

One value passes these checks and is refused by the queue as it stores the mail, in the queue's own words: a `delay` or `backoff` that would end later than the latest time the queue can store, which names the delivery job rather than the mail ([`QueueOptionInvalidError`](../queue/errors.md#queueoptioninvaliderror)).

What each option does once the mail is queued is the queue's: [Queueing — Options](../queue/queueing.md#options) owns the rules.

---

## Which queue mail goes on

A queued mail goes on the app's default queue, `default` in a new app, unless the call, the mail class or `mail.queue.queue` names another. It never goes on `voltis`, the queue the framework keeps for its own jobs, and naming `voltis` is refused.

An app that wants mail kept apart from its other jobs gives it a queue of its own with one line in `config/mail.ts`:

```typescript
// Illustrative — config/mail.ts
queue: {
    connection: null,
    queue: 'mail',
    maxAttempts: 1,
    backoff: Backoff.fixed(Duration.ofMinutes(1)),
},
```

With mail on its own queue, a slow job, such as an import, never holds a password reset up, and mail can have workers of its own:

```bash
bun voltis queue:work --queue=mail
bun voltis queue:work --queue=default
```

**A worker started with `--queue` sends mail only when it serves the mail's queue.** `--queue=default` alone leaves mail on `mail` waiting, and `--queue=documents` alone leaves mail on `default` waiting. A plain `queue:work` takes from every queue ([Workers — How a worker picks its next job](../queue/workers.md#how-a-worker-picks-its-next-job)).

---

## What can be queued

`queue()` checks the mail when it is called, so a mistake shows in the code that made it, not later in a worker:

- **A mail class's props must be plain data:** text, numbers, booleans, arrays, plain objects, and the date and time types. A class instance, bytes or a function is refused. Pass an id, and load the rest in the mail class, which runs in the worker:

  ```
  The mail 'ReceiptMail' cannot be queued: its props must be plain data, since the queue stores them: text, numbers, booleans, arrays, plain objects, and the date and time types. The value at props.order is none of these. Pass an id and load the rest in the mail class, or send the mail now with send().
  ```

- **A mail class must be one the worker can find again:** exported by name from a file of its own under `modules/` or `shared/`, as every mail class `send()` takes must be ([Mail classes](./mail-classes.md)).
- **An inline mail can be queued only when it is text alone.** One with an HTML body, or with attachments, needs a mail class, which the worker builds. One with no text body has nothing to store.

A refusal of these kinds is an [`UnqueueableMailError`](./errors.md), whose `reason` says which: `props-not-plain-data`, `inline-html-body`, `inline-attachments` or `inline-no-text-body`. Its type is `UnqueueableMailReason`, from `voltis/mail`. An inline mail is also built when it is queued, so a fault in it, such as a text body that is empty or an address that cannot be used, is refused then with the error a `send()` would throw.

An app booted with no Queue module has nowhere to store a mail, so `queue()` there throws [`MailQueueUnavailableError`](./errors.md). `send()` still works.

---

## Retries

**By default a queued mail gets one attempt, and is never sent twice.** If its attempt fails, it is recorded as failed and is not tried again. A mail with one attempt is carried by a job that runs at most once (`runOnce`), so even a worker lost in the middle of sending it never leads to a second send.

Turn retries on for mail that must arrive, on the mail class, on the call, or for every mail with `mail.queue.maxAttempts`:

```typescript
// Illustrative — on a mail class
public static override readonly maxAttempts = 3;
public static override readonly backoff = Backoff.fixed(Duration.ofMinutes(5));
```

**With retries, a mail can arrive twice.** A worker can be lost, or an attempt can pass its timeout, just after the mail server took the mail and before that was recorded. The attempt that follows sends the mail again. One attempt never sends twice, and may not arrive; more than one tries again after a failure while attempts are left, and may send it twice. For mail that must arrive, such as a password reset or a receipt, a second copy is the lesser harm.

### Refused for good, or for now

When the mail server is reached and refuses the mail, the send fails with [`MailRejectedError`](./errors.md), whose `isPermanent` says whether the refusal is final:

- **A permanent refusal fails the mail at once,** whatever attempts it has left. A `5xx` reply, such as `550` for a mailbox that does not exist, says the server will refuse the same mail again, so trying again only repeats the refusal.
- **A temporary refusal is retried while the mail has attempts left.** A `4xx` reply, such as `451`, asks the sender to try again later.
- **A failure that is not the server's judgement of the mail,** such as a connection that could not be made, a login the server refused, or a reply that never came, is a [`MailTransportError`](./errors.md), and is retried while the mail has attempts left too.

With the default of one attempt, a temporary refusal fails the mail as a permanent one does, since nothing is tried again.

**Greylisting** is the most common temporary refusal. A server that greylists refuses mail from a sender it has not seen before with a temporary `451`, and accepts the same mail when the sender tries again some minutes later: real mail servers try again, and most tools that send spam do not. A mail that goes through a greylisting server needs more than one attempt, and a backoff of minutes, since a retry that comes too soon is refused the same way:

```typescript
// Illustrative — on a mail class sent to servers that may greylist
public static override readonly maxAttempts = 4;
public static override readonly backoff = Backoff.exponential({ from: Duration.ofMinutes(5), upTo: Duration.ofMinutes(30) });
```

**A recipient refused while others were accepted is not retried.** When the server accepts the mail for some recipients and refuses others, temporarily or not, the mail was sent: it counts as sent, `MailSentEvent` is dispatched, and the refusal is logged as a warning on the `Mail` channel, naming the refused recipients:

```
A mail was sent, but the mail server refused some of its recipients. The others were sent it.
```

A `send()` caller that wants to try again on its own reads `isPermanent` from the error, and `rejected` from what `send()` resolves with.

---

## When the outcome is not known

These failures leave it unknown whether the mail was sent, since the mail server may already have taken it:

- **A worker lost while it was sending the mail,** such as one killed or crashed. Once its lease lapses, another worker takes the job up: it fails a mail with one attempt without running it again. A mail with attempts left is run again while `jobs.onLeaseLost` in `config/queue.ts` is `LeaseLost.Retry`, as in a new app, and failed as `outcome-unknown` when it is `LeaseLost.Fail`.
- **An attempt that passed its timeout.** The attempt is stopped, and the send with it. The timeout is the mail class's `timeout`, or the queue's `jobs.timeout`, 5 minutes in a new app. The mailer's own waits, such as the SMTP mailer's connect and idle timeouts in `config/mail.ts`, are much shorter, so an attempt rarely reaches it.

What the app sees, once the mail will not be tried again:

- **[`MailFailedEvent`](./events.md) with the reason `outcome-unknown`,** and, when the history is on, a row with the status `outcome-unknown`, not `failed`.
- **For a timeout, the module's own message** in the event's `errorMessage` and the row's `error`, in place of the queue's:

  ```
  Whether the mail was sent is not known: the attempt sending it passed its timeout of 120000ms before it finished, and the mail server may already have taken the mail.
  ```

- **The failed jobs table** records the job as failed, the queue's word for a job that failed through its exception chain or with its worker.

A mail with attempts left that meets either is tried again, and can arrive twice. Nothing is reported for an attempt that will be tried again.

---

## Sending a failed mail again

A queued mail that failed is in the queue's failed jobs table, and `queue:retry` is how it is sent again. There is no second retry system of mail's own.

```bash
bun voltis queue:failed
bun voltis queue:retry 019a2b3c-4d5e-7f60-8a9b-0c1d2e3f4a5b --force
```

**A mail with one attempt, the default, goes back only with `--force`,** since it is carried by a job that runs at most once, and the queue cannot tell whether the mail server took it before it failed. Retrying it can send it twice. A mail with more than one attempt goes back without `--force` ([Inspecting the queue — `queue:retry`](../queue/inspecting-the-queue.md#queueretry)).

---

## How a queued mail shows in the queue

A queued mail is one of the framework's own jobs, on the app's own queue: `voltis:DeliverQueuedMailOnceJob` for a mail with one attempt, and `voltis:DeliverQueuedMailJob` for one with more. The queue's commands and tables mark it as the framework's ([Inspecting the queue — How queued work shows](../queue/inspecting-the-queue.md#how-queued-work-shows)).

**The queue's commands know a queued mail only by its delivery job, not by its mail class.** `queue:failed` shows every failed mail as `voltis:DeliverQueuedMailOnceJob` or `voltis:DeliverQueuedMailJob`, and `queue:retry --job=voltis:DeliverQueuedMailJob` puts back every failed mail of that delivery job, whatever its class. To retry one kind of mail, find its failed jobs by the class name their payload holds, and retry them by id ([Inspecting the queue — Querying them](../queue/inspecting-the-queue.md#querying-them)):

```sql
select id
from failed_jobs
where payload->'mail'->>'className' = 'WelcomeMail';
```

Its row's payload holds what was stored: the mailer's name, the message id, the recipients and the reply-to addresses, and either the mail class's key with its props and the sender when the call named one, or an inline mail's subject, text, headers and sender. A mail class's row holds no rendered email, no attachment and no link, so a queued mail's links never sit in the queue's tables.

---

## The app's own job handlers see a mail's failures

A failed attempt of a queued mail goes through the queue's exception chain, as an app's job's does ([Failures and retries — The exception chain](../queue/failures-and-retries.md#the-exception-chain)):

- **The framework's own handler for mail decides one case:** a permanent refusal, which it fails at once.
- **Every other failure passes on** to the handlers the app maps in `bootstrap/JobKernel.ts`, then to the framework's default, which retries while the mail has attempts left. So a mapping for `MailError`, or for a catch-all such as `Error`, decides a queued mail's failed attempt with its `render()`. Its `report()` is not called: the framework's handler for mail has already logged the attempt ([Failures and retries — Framework jobs](../queue/failures-and-retries.md#framework-jobs)).
- **A handler that returns `JobOutcome.drop()` for a mail** removes the job with no record: no row in the failed jobs table, no `MailFailedEvent` and no history row, since what reports a failed mail runs only for a job that failed. Return `JobOutcome.fail()` to stop a mail and keep it reported.

---

## Mail waiting across a deploy

A queued mail is built from what was stored, by whatever code the worker runs when it takes the job. A deploy that changes what the stored mail names fails it in the worker:

| What changed | What the worker throws |
|---|---|
| The mail class was renamed, moved or removed | [`InvalidMailClassError`](./errors.md), reason `no-longer-found` |
| The mailer it names was removed from `config/mail.ts` | [`UnknownMailerError`](./errors.md) |
| The stored data is not what `queue()` writes: edited by hand, or queued by a newer version of the app | [`QueuedMailPayloadError`](./errors.md), naming the field |

Each is a failed attempt, tried again while the mail has attempts left and then failed, and reported as a failed mail with the reason `error`. A mail whose stored data cannot be built from is still reported, from the facts that name it: its id, its mailer, its class's name and its recipients. When one of those cannot be read either, no event can name the mail, so it is logged once as an error on the `Mail` channel, naming the job's id and the field, and the job stays in the failed jobs table with no event and no history row.

Keep a mail class at its place, and a mailer in `config/mail.ts`, until the mail queued for it has been sent, as for a job class ([Jobs — Moving or renaming a job class](../queue/jobs.md#moving-or-renaming-a-job-class)).

---

## A mail to go later

A delay holds a mail back until later, such as a feature tip a week after sign-up:

```typescript
// Illustrative — inside a handler that injects MailManager
await this.mail.to(account.email).queue(FeatureTipMail, { accountId: account.id }, { delay: Duration.ofDays(7) });
```

A delay needs a `database` queue connection and a worker: on `sync` the mail is sent at once. To decide at that later time whether the mail should still go, such as only if the account still exists and has not turned tips off, queue a job of the app's own with the delay instead, which checks and then sends the mail with `send()`.

---

## What to watch

- **The default is one attempt.** Turn retries on for mail that must arrive, and know that a mail with retries can arrive twice.
- **Mail with retries to servers that greylist needs a backoff of minutes.**
- **A worker started with `--queue` must serve the mail's queue,** or mail waits.
- **`queue:retry` needs `--force` for a mail with one attempt,** and can then send it twice.
- **A handler that drops a mail's job also drops its report.**

---

## Related

- [Sending mail](./sending-mail.md) — `send()`, the call `queue()` mirrors, and where mail can be sent from.
- [Mail and transactions](./mail-and-transactions.md) — why `queue()` is the call to use inside a transaction.
- [Events](./events.md) — `MailFailedEvent` and its reasons, for a queued mail and for a sent one.
- [The mail history](./mail-history.md) — the row a queued mail's outcome writes.
- [Configuration](./configuration.md) — the `queue` block of `config/mail.ts`, and the mailer's own timeouts.
- [Failures and retries](../queue/failures-and-retries.md) — the exception chain, backoff and `runOnce`, which a queued mail goes through as any job does.
- [Workers](../queue/workers.md) — running the workers that send queued mail, and the timeout of an attempt.
