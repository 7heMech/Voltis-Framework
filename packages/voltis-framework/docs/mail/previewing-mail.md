# Previewing mail

`preview()` takes what `send()` takes, builds the mail exactly as `send()` would, and resolves with it instead of sending it. It is for looking at a mail on a page of the app's own while designing it, and for checking a mail in a test.

```typescript
// Illustrative — inside a controller that injects MailManager
const preview = await this.mail.to('ada@example.com').preview(WelcomeMail, { name: 'Ada' });

preview.subject;   // 'Welcome, Ada'
preview.html;      // the HTML body, ready for a browser
preview.text;      // the text body
```

It is on whatever `to()` returns, so the `Mail` facade has it too: `Mail.to(address).preview(...)`, and `Mail.mailer(name).to(address).preview(...)`.

---

## What it resolves with

A `MailPreview`, from `voltis/mail`:

| Field | What it holds |
|---|---|
| `subject` | The subject, made safe as it would be sent |
| `from` | The sender, as `{ address, name }`: the call's, the mail class's or `config/mail.ts`'s |
| `to`, `cc`, `bcc`, `replyTo` | Each a list of `{ address, name }` |
| `html` | The HTML body, or `null` for a mail with a text body alone |
| `text` | The text body, or `null` for a mail with an HTML body alone |
| `headers` | The mail's own headers, each a `MailHeader`, `{ name, value }`, beside the ones every mail has |
| `files` | The files the mail would carry: those its HTML body embeds, then those it attaches. Each is a `MailPreviewFile`: `name`, `mediaType`, `sizeInBytes`, and `isEmbedded`, whether the HTML body shows it in place |

**The HTML body differs from the one that would be sent in one way.** A file a mail view embeds is named, in the sent email, by a `cid:` address, which only a mail client understands. In the preview each of those is written as a `data:` address that holds the file itself, so a browser shows the image.

A preview holds no message id, since it is of no mail that will exist.

---

## Showing a mail on a page of the app's own

The example app's mail demo (`modules/Calendar/Interface/Controllers/MailDemoController.ts`, at `/mail-demo` in development) is the worked example. Its page shows the mail's sender, subject, files and text body, and the HTML body in a frame:

```typescript
// Illustrative — MailDemoController, the page and the frame's own route
public async show(context: Context): Promise<HttpResponse>
{
    const preview = await this.mail.to('ada@example.com').preview(EventReminderMail, DEMO_EVENT);

    return context.response.view(MailDemoView, {
        subject: preview.subject,
        text: preview.text,
        files: preview.files,
    });
}

public async previewFrame(context: Context): Promise<HttpResponse>
{
    const preview = await this.mail.to('ada@example.com').preview(EventReminderMail, DEMO_EVENT);

    return context.response
        .html(preview.html ?? '')
        .setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src data:");
}
```

```typescript
// Illustrative — MailDemoView, where the page places the frame
html`
    <iframe
        src="${ this.route('calendar.mail-demo.preview') }"
        title="The email's HTML body"
        width="100%"
        height="420"
        sandbox
    ></iframe>
`
```

Why it is built this way:

- **The email's HTML is shown in a frame of its own, from a route of its own,** never written into the page. An email is written with inline styles, and an app's content security policy forbids those on its pages ([Views — Security](../views/security.md)).
- **The frame's route answers with a policy of its own:** the inline styles an email is written with, and images from `data:` addresses, which is how the preview carries embedded images, and nothing else. No script runs, and nothing is loaded from anywhere.
- **The frame is `sandbox`ed,** so even its own document runs no script and cannot reach the page around it.
- **`response.html()` writes its string as it is,** with no escaping: the preview's HTML is the app's own mail, already rendered and escaped by its mail views.

---

## In a test

`preview()` builds the mail with no mailer, no mail server and no queue, so a test reads what a mail would hold: its subject, its bodies, its recipients and its files. [Testing](./testing.md) shows it in use.

---

## What it does, and does not do

- **Nothing is sent.** No mailer is used, so no mail server is reached, and `preview()` works with any default mailer.
- **Nothing is reported.** No event is dispatched and no history row is written.
- **It builds the mail as `send()` does.** The mail class is built by the container, with its dependencies; its methods run; its view renders; every file it attaches or embeds is read from the disk. So a mail that cannot be built throws from `preview()` what it would throw from `send()`: an attachment that is not there, a header the mail class gives that is refused, a value a view cannot write.
- **It is allowed inside a database transaction,** since nothing could need taking back ([Mail and transactions](./mail-and-transactions.md)).
- **It is refused from work that outlived its request,** with `RequestScopeEndedError`, as a send is: the request the mail class would be built in has gone.
- **It is refused once the Mail module has closed,** late in shutdown, with `MailClosedError`, as a send is: the services the mail class is built from may be shutting down too.

---

## What to watch

- **A preview can hold a working link.** Links a mail class builds itself are built as they would be for the real mail, so a preview of a mail with a signed link of the app's own holds a link that works. Keep a preview page away from visitors: answer it only in development, as the example app's demo does, or behind a check of the app's own.
- **An auth mail's preview holds no working link.** An auth mail class makes no link or code itself: it is handed them in its props, so a preview shows the link or code you pass it, which works nowhere ([Auth mail](../auth/auth-mail.md)).
- **A preview reads files as a send does,** so a preview of a mail with large attachments reads them all.
- **An image the mail links, rather than embeds, is blocked** by the frame's policy above, which allows only `data:` images. Add the image's host to `img-src` on the frame's route to see it.
- **A preview's HTML is larger than the email's own:** each embedded image is written into it in full, as base64 text about a third larger than the file.

---

## Related

- [Sending mail](./sending-mail.md) — `send()`, which `preview()` mirrors.
- [Mail views](./mail-views.md) — what renders into a preview's HTML body.
- [Attachments and images](./attachments-and-images.md) — the files a preview lists, and how an embedded image is carried.
- [Testing](./testing.md) — checking a mail in a test with `preview()`.
- [Security response headers](../core-concepts/http/security-headers.md) — the app's own content security policy, which a preview frame's route replaces with one of its own.
