# Mail classes

A mail class describes one kind of email the application sends: its subject, its bodies, and anything else it carries, such as a sender, headers or attachments. Its data arrives as `this.props`, and it is sent by naming the class.

```typescript
// modules/Ops/Application/Mail/DiskSpaceMail.ts
import { text } from 'voltis/mail';
import { MailMessage } from '@shared/Application/Mail/MailMessage';

type DiskSpaceMailProps = {
    readonly host: string;
    readonly percentUsed: number;
};

export class DiskSpaceMail extends MailMessage<DiskSpaceMailProps>
{
    public override subject(): string
    {
        return `Disk nearly full on ${ this.props.host }`;
    }

    public override text(): string
    {
        return text`
            The disk on ${ this.props.host } is ${ this.props.percentUsed }% full.
        `;
    }
}
```

```typescript
await this.mail.to('ops@example.com').send(DiskSpaceMail, { host: 'web-1', percentUsed: 91 });
```

A mail class extends the app's shared base, `@shared/Application/Mail/MailMessage`, which every new app has. The base extends `MailMessage` from `voltis/mail`, so a convention every mail of the app shares has one home. `subject()` is required, and a mail has `html()`, `text()` or both.

---

## Props

A mail class names the type of its props, and reads them through `this.props`. The class and its props are given together, so the compiler refuses a missing or misspelt prop at the call.

A mail that needs no data extends the base with no type, and is sent with no props:

```typescript
// modules/Ops/Application/Mail/HealthCheckMail.ts
import { MailMessage } from '@shared/Application/Mail/MailMessage';

export class HealthCheckMail extends MailMessage
{
    public override subject(): string
    {
        return 'Mail is working';
    }

    public override text(): string
    {
        return 'This email was sent to check that the application can send mail.';
    }
}
```

```typescript
await this.mail.to('ops@example.com').send(HealthCheckMail);
```

A mail that is queued is stored as its class and its props, so its props must be plain data: text, numbers, booleans, arrays, plain objects, and the date and time types ([Queueing mail](./queueing-mail.md)). Pass ids and values, and let the mail class read anything larger through a dependency.

---

## The HTML body

`html()` returns the HTML body: a mail view, which is the usual shape.

```typescript
// modules/Shop/Application/Mail/InvoiceReadyMail.ts, in the class
public override html(): InvoiceReadyMailView
{
    return new InvoiceReadyMailView({ name: this.props.name, downloadUrl: this.downloadUrl });
}
```

[Mail views](./mail-views.md) covers writing one, with a layout and components. A short body can be an `html` template written in the method itself, with no view of its own:

```typescript
// modules/Shop/Application/Mail/ReceiptMail.ts, in the class
public override html(): Template
{
    return html`
        <p>Thank you for your order.</p>
        <p>Total: ${ this.money.format(this.props.totalInPence) }</p>
        <p><a href="${ this.route('orders.show', { id: this.props.orderId }) }">View your order</a></p>
    `;
}
```

A template written here is rendered as a mail view's is, with the same escaping and the same rules for links. It has no `styles()` or `embed()`, which belong to a mail view.

---

## The text body

`text()` returns the plain-text body, written with the `text` tag from `voltis/mail`:

```typescript
// modules/Shop/Application/Mail/InvoiceReadyMail.ts, in the class
public override text(): string
{
    return text`
        Hello ${ this.props.name },

        Your invoice ${ this.props.invoiceNumber } is ready. Download it within seven days:
        ${ this.downloadUrl }
    `;
}
```

The `text` tag is to plain text what `html` is to HTML:

- **The indentation the template shares with the method is removed,** with its first and last blank lines, so the body can be indented with the code around it. A line indented more than the rest keeps the difference.
- **A value is text or a number.** Anything else is refused with `InvalidPlainTextValueError`, so `undefined` or `[object Object]` never reaches an inbox. To leave a place blank, write an empty string: `${ note ?? '' }`.
- **Control characters are removed from a value,** apart from a tab and a line feed, since a mail client or a terminal may act on one.
- **Nothing is escaped.** Plain text has no markup, so `<b>` in a value is shown as `<b>`.

A refused value names the text written just before it:

```
A value in a text`…` body is null, near "Hello ". A value there is text or a number. Write an empty string to leave a place blank.
```

`text()` may also return any string it builds itself. A text body that is empty, or only white space, is refused: a mail with no text body does not override `text()`.

### Writing both bodies

A mail with an HTML body and a text body is sent as one email holding both, and each reader's mail client shows the one it can, or the one its reader prefers. Nothing is derived from the HTML: a mail with only `html()` is sent with no text body. Write `text()` for any mail that matters, such as a password reset or a receipt, so it reads well in a client that shows plain text and can be read aloud cleanly.

Build each link once, in a getter or a private method, and use it in both bodies, as `downloadUrl` is above.

---

## Who it is from, and where replies go

```typescript
// modules/Shop/Application/Mail/ReceiptMail.ts, in the class
public override from(): MailAddressInput
{
    return { address: 'orders@example.com', name: 'Example Shop orders' };
}

public override replyTo(): MailRecipients
{
    return 'help@example.com';
}
```

- **The sender** is the call's `from()`, else the mail class's `from()`, else `mail.from` in `config/mail.ts`. A mail that names a sender in none of these places is refused with `MailContentError`.
- **Where replies go** is the call's `replyTo()`, else the mail class's. With neither, a reply goes to the sender.

Most apps set `mail.from` once and give a mail class a `from()` only when that mail should come from somewhere else, such as an orders address. Keep every sender on the domain the app's mail provider is set up to send for: receiving mail servers check that the sender's domain matches the one the mail was signed for, and refuse or junk mail that fails ([Going to production](./going-to-production.md)).

---

## Headers

`headers()` returns the headers the email carries beside the standard ones, such as an unsubscribe header:

```typescript
// modules/Newsletter/Application/Mail/NewsletterMail.ts, in the class
public override headers(): MailHeaders
{
    return {
        'List-Unsubscribe': `<${ this.unsubscribeUrl }>`,
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    };
}

private get unsubscribeUrl(): string
{
    return this.signedRoute('newsletter.unsubscribe', { subscriber: this.props.subscriberId });
}
```

- **A header's name** is letters, digits and hyphens.
- **A header's value** is text that is not empty, with no line break or control character in it, since a line break in a header would start another header. White space at its ends is removed.
- **The headers the framework writes itself are refused here,** each with an error that says how that header is set: `From` and `Sender` (`from()`), `To`, `Cc` and `Bcc`, `Reply-To` and `Subject` by the method that sets each, and `Date`, `Message-ID`, `MIME-Version`, `Content-Type` and `Content-Transfer-Encoding`, which the framework writes itself.

A header that cannot be written throws `InvalidMailHeaderError`, such as:

```
The header 'Subject' of a mail cannot be written: it is one the framework writes itself. Set it as the mail's subject.
```

Use headers for what an email's readers and mail servers act on: an unsubscribe link, a provider's own header, a reference of the app's own.

---

## Attachments

`attachments()` returns the files the email carries, each made with `MailAttachment.fromPath()` or `MailAttachment.fromBytes()`:

```typescript
// modules/Shop/Application/Mail/InvoiceMail.ts, in the class
public override attachments(): MailAttachment[]
{
    return [
        MailAttachment.fromPath(`storage/invoices/${ this.props.invoiceNumber }.pdf`, { name: 'invoice.pdf' }),
    ];
}
```

[Attachments and images](./attachments-and-images.md) covers both, where a file is read from, and the files a queued mail needs on the worker's host.

---

## Links

A mail class has the same link helpers as a mail view: `route()`, `url()`, `signedRoute()` and `temporarySignedRoute()`, each protected, for use inside the class.

```typescript
// modules/Shop/Application/Mail/InvoiceReadyMail.ts, in the class
private get downloadUrl(): string
{
    return this.temporarySignedRoute(
        'invoices.download',
        Clock.now().plus(Duration.ofDays(7)),
        { invoice: this.props.invoiceId }
    );
}
```

- **Every link is a full URL on `app.url`,** such as `https://example.com/invoices/download?…`. An inbox has no page for a path to be read against, so a mail's links have no path-only form, and the address is never taken from a request.
- **`route()` and the signed helpers fill the route's path from the parameters,** and any left over go in the query string, as they do everywhere ([URL generation](../core-concepts/url-generation.md)).
- **A signed link** stops working if any part of it is changed, and a temporary one also stops at the time given ([Signed URLs](../core-concepts/signed-urls.md)). A queued mail's links are built when the mail is sent, so a temporary link's time starts then.
- **The helpers work inside the mail's methods,** which the framework calls after it has built the mail and given it its props. Called in the constructor, or on a mail built with `new`, they throw `MailHelperUnavailableError`.

---

## Dependencies

The framework builds a mail class through the container, afresh for each mail, so it takes its dependencies through its constructor, as a job or a handler does:

```typescript
// modules/Shop/Application/Mail/ReceiptMail.ts
import { html } from 'voltis/view';
import type { Template } from 'voltis/view';
import type { MailAddressInput, MailRecipients } from 'voltis/mail';
import { MailMessage } from '@shared/Application/Mail/MailMessage';
import { MoneyFormatter } from '@modules/Shop/Application/Services/MoneyFormatter';

type ReceiptMailProps = {
    readonly orderId: string;
    readonly totalInPence: number;
};

export class ReceiptMail extends MailMessage<ReceiptMailProps>
{
    public constructor(private readonly money: MoneyFormatter)
    {
        super();
    }

    public override subject(): string
    {
        return `Your receipt for ${ this.money.format(this.props.totalInPence) }`;
    }

    public override html(): Template
    {
        return html`
            <p>Thank you for your order.</p>
            <p>Total: ${ this.money.format(this.props.totalInPence) }</p>
            <p><a href="${ this.route('orders.show', { id: this.props.orderId }) }">View your order</a></p>
        `;
    }

    public override from(): MailAddressInput
    {
        return { address: 'orders@example.com', name: 'Example Shop orders' };
    }

    public override replyTo(): MailRecipients
    {
        return 'help@example.com';
    }
}
```

- **The mail class is where services are used.** It prepares what its view shows, as a controller does for a page's view, and passes the result to the view as props. A mail view takes no dependencies.
- **The props are not there yet inside the constructor.** The framework gives the mail its props once it has built it, before it calls any of the mail's methods.
- **The class is built in the scope of the code that sends it,** so a request-scoped service is that request's own. A queued mail is built in its delivery job's own scope, in the queue worker.
- **Its dependencies are not checked at boot.** The boot checks the classes the app binds, the listeners its modules register and the jobs they schedule, and a mail class is usually none of those: it is found when it is sent. So a dependency the container cannot build, such as a contract with no binding, fails the mail's first send, not the boot, with the container's error naming the parameter and the mail class: `Cannot resolve parameter 'money: MoneyFormatter' of 'ReceiptMail'` ([The service container — Common boot and resolve errors](../core-concepts/service-container.md#common-boot-and-resolve-errors)). A `send()` throws it and reports the mail as failed; a queued mail fails its attempt in the worker. Send each mail class once in a test, or with `preview()`, to find such a mistake before a real mail does.

### Methods that wait

Each method may be async, so it can await a dependency:

```typescript
// modules/Accounts/Application/Mail/PlanRenewalMail.ts, in the class
public override async subject(): Promise<string>
{
    const account = await this.accounts.forUser(this.props.userId);

    return `Your ${ account.planName } plan renews next week`;
}
```

The framework calls each method once for each mail.

---

## Where mail classes live

```tree
shared/Application/Mail/
  MailMessage.ts                 ← the app's base for mail classes
  Views/
    Layouts/                     ← mail layouts several modules use
    Components/                  ← mail components several modules use
modules/Accounts/Application/Mail/
  WelcomeMail.ts                 ← a mail class, <Name>Mail
  Views/
    WelcomeMailView.ts           ← its mail view, <Name>MailView
    Layouts/                     ← the module's own mail layouts, when it has any
    Components/                  ← the module's own mail components, when it has any
```

Mail is sent from handlers, listeners and jobs, which belong to the application layer and cannot import the interface layer, so mail classes and their views sit under `Application/`, not beside a page's views in `Interface/Views/`.

---

## What is made safe for you

- **A subject:** invisible characters that change the direction of text are removed, each run of line breaks and control characters becomes one space, and the ends are trimmed. A subject left empty is refused with `MailContentError`. A line break in a subject is how a value would add a header of its own, so none is kept.
- **A name beside an address,** in `from()`, `replyTo()` and the recipients: made safe in the same way. A name left empty is dropped, and the address is sent alone.
- **A value in a `text` body:** control characters removed, apart from a tab and a line feed, and line and paragraph separators turned into line feeds, as the `text` tag's rules above say.

Text in a right-to-left script, such as Arabic or Hebrew, needs none of the removed direction controls, so it is sent as it was written.

A value holding a lone surrogate, half of a character such as an emoji, cannot be sent as UTF-8 without being changed, so a subject or a body holding one is refused rather than repaired.

---

## What makes a class one the framework can send

A mail class is found and built by the container, as it is in a built app and in a queue worker. So `send()` and `queue()` both check that the class can be found there, in development as in production, and refuse it with `InvalidMailClassError` when it cannot. Its `reason` says why:

| `reason` | What was wrong | What to change |
| --- | --- | --- |
| `not-a-mail-class` | What was passed is not a class that extends `MailMessage`. | Pass a mail class with its props, or an inline mail object. |
| `instance` | A mail built with `new` was passed. | Pass the class and its props: `send(WelcomeMail, { name })`. |
| `not-transient` | The class is bound as a singleton or request-scoped, and one instance cannot hold each mail's props. | Remove the binding, or bind it as transient. |
| `unexported` | Its file does not export it, so a built app could not find it. | Export it by name. |
| `unscanned` | It is declared outside the folders the app's classes are read from. | Declare it in a file of its own under `modules/` or `shared/`. |
| `ambiguous` | More than one class of its name was found. | Give one of them another name. |
| `no-longer-found` | A queued mail names a class that was moved, renamed or removed after the mail was queued. | Queue the mail again ([Queueing mail](./queueing-mail.md)). |

A mail that is a class but cannot be built from what it returned, such as one with no body or no sender, throws `MailContentError`, whose `problem` names what was missing ([Errors](./errors.md)).

---

## How a queued mail is sent

A mail class can say how it is queued when the call does not, with statics:

```typescript
// modules/Shop/Application/Mail/InvoiceMail.ts, in the class
public static override readonly maxAttempts = 3;
public static override readonly backoff = Backoff.fixed(Duration.ofMinutes(5));
public static override readonly queue = 'mail';
```

| Static | What it sets |
| --- | --- |
| `queue` | The queue the mail goes on. |
| `connection` | The queue connection the mail goes on. |
| `maxAttempts` | How many attempts the mail gets. One, the default, means it is never sent twice. |
| `backoff` | How long it waits between attempts. |
| `delay` | How long it waits before it is sent. |
| `timeout` | How long one attempt to build and send it may run. `null` means no limit. |

None of these changes `send()`, which always sends at once and once. [Queueing mail](./queueing-mail.md) covers each, with the order in which the call, the class and `config/mail.ts` are read.

---

## Related

- [Sending mail](./sending-mail.md) — the call that sends a mail class, and what it gives back.
- [Mail views](./mail-views.md) — writing the HTML body `html()` returns.
- [Designing an email](./designing-an-email.md) — what holds up in mail clients.
- [Attachments and images](./attachments-and-images.md) — `attachments()`, and the files a mail reads.
- [Queueing mail](./queueing-mail.md) — the statics above, and retries.
- [Errors](./errors.md) — `MailContentError`, `InvalidMailClassError` and the rest, with their messages.
