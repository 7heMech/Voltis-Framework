# Attachments and images

A mail class attaches files with `attachments()`, and a mail view carries an image inside the email with `embed()`. Both read a file from the local disk when the mail is sent, and an attachment can also be made from bytes the app already holds.

```typescript
// modules/Billing/Application/Mail/InvoiceMail.ts
import { MailAttachment, text } from 'voltis/mail';
import { MailMessage } from '@shared/Application/Mail/MailMessage';

type InvoiceMailProps = {
    readonly invoiceNumber: string;
    readonly lineCount: number;
};

export class InvoiceMail extends MailMessage<InvoiceMailProps>
{
    public override subject(): string
    {
        return `Invoice ${ this.props.invoiceNumber }`;
    }

    public override text(): string
    {
        return text`
            Your invoice ${ this.props.invoiceNumber } is attached, with its ${ this.props.lineCount } lines as a spreadsheet.
        `;
    }

    public override attachments(): MailAttachment[]
    {
        return [
            MailAttachment.fromPath(`storage/invoices/${ this.props.invoiceNumber }.pdf`),
            MailAttachment.fromBytes(new TextEncoder().encode(this.linesAsCsv()), {
                name: `invoice-${ this.props.invoiceNumber }.csv`,
                mediaType: 'text/csv',
            }),
        ];
    }

    private linesAsCsv(): string
    {
        return 'description,amount\r\nConsulting,1200.00\r\n';
    }
}
```

---

## Attaching a file

`attachments()` returns a list of `MailAttachment`, each made in one of these ways:

- **`MailAttachment.fromPath(path, options?)`** names a file on the disk, by a path from the application's root folder (`storage/invoices/2026-0042.pdf`) or an absolute one. It only names the file: the file is read when the mail is sent.
- **`MailAttachment.fromBytes(bytes, { name, mediaType })`** takes content the app holds in memory, such as a report it has just built, as a `Uint8Array`. Text becomes bytes with `new TextEncoder().encode(text)`.

`attachments()` may be `async`, so it can await a service the mail class injects. It runs each time the mail is built: when it is sent, and when it is previewed.

### Names and media types

| | From a path | From bytes |
|---|---|---|
| The name the recipient sees | The file's own name, unless `name` is given | `name`, required |
| The media type | Read from the file's extension, unless `mediaType` is given. An extension that names no type gives `application/octet-stream` | `mediaType`, required |

A media type is written as `type/subtype` with nothing after it, as `application/pdf` is, and is lower-cased.

The options are typed `MailAttachmentOptions` for `fromPath()`, which also takes `allowOutsideApplicationRoot` ([Where a file is read from](#where-a-file-is-read-from)), and `MailBytesAttachmentOptions` for `fromBytes()`, both from `voltis/mail`.

```typescript
// Illustrative — inside attachments()
MailAttachment.fromPath('storage/exports/2026-11.dat', { name: 'November export.csv', mediaType: 'text/csv' })
```

---

## Embedding an image

`this.embed(path)` in a mail view carries an image inside the email, so it shows without anything being loaded from the web:

```typescript
// shared/Application/Mail/Views/Components/MailLogo.ts
import { MailView } from 'voltis/mail';
import { html } from 'voltis/view';
import type { Template } from 'voltis/view';

export class MailLogo extends MailView
{
    public render(): Template
    {
        return html`
            <img src="${ this.embed('public/img/logo.png') }" alt="Acme" width="120" height="40">
        `;
    }
}
```

- **What it returns** is the address the email names the image by, a `cid:` address that points at another part of the same email. It is written only as the whole value of an attribute that holds an address, such as `src`.
- **A path embedded more than once in one email is carried once,** so a logo a layout and a component both embed as `public/img/logo.png` is one part of the email. The path is compared as it is written, so write it the same way each time: `./public/img/logo.png` or an absolute path to the same file is another part.
- **It takes one option, `allowOutsideApplicationRoot`,** described below. The image's media type is read from its extension.
- **The file is read when the mail is sent,** after the HTML body has rendered, by the same rules as an attachment named by its path.

Whether to embed an image or link it with `this.url('/img/logo.png')` is a design choice with costs on each side: [Designing an email](./designing-an-email.md) weighs them. [Mail views](./mail-views.md) teaches the rest of what a mail view can write.

---

## Where a file is read from

A relative path is read from the application's root folder. An absolute path is allowed too. Either way, the file must be inside the application's root folder, unless the call says otherwise:

```typescript
// Illustrative — inside attachments(), and inside a mail view
MailAttachment.fromPath('/var/exports/report.pdf', { allowOutsideApplicationRoot: true })

html`<img src="${ this.embed('/srv/shared/brand/logo.png', { allowOutsideApplicationRoot: true }) }" alt="Acme">`
```

**Why the default is safe.** A path is the application's own code's to give, never a visitor's. Still, a path is often built from a value, such as an invoice number, and a value holding `../` could otherwise reach a file anywhere on the host: a key, a config file, another app's data. With the default, such a path is refused before the disk is touched, so a refused path learns nothing about what is at it:

```
The attachment "../../etc/hosts" cannot be read: its path is outside the application's root folder. To read a file from elsewhere on purpose, pass { allowOutsideApplicationRoot: true } to MailAttachment.fromPath() or embed().
```

Pass `allowOutsideApplicationRoot: true` only for a path the code names in full, never for one built from a value someone else gave.

What is read must also be a regular file: a directory, and nothing at all at the path, are refused as missing.

---

## Symbolic links

A symbolic link is never read, for an attachment or for `embed()`. A path that names a link is refused as `missing`, as a directory is, and a path that leads through a link, a folder on the way to the file, is refused as `reached-through-link`. A link put where a file was expected would otherwise attach the file it points to, which may be one the path was never meant to reach:

```
The attachment "storage/invoices/2026-0042.pdf" cannot be read: its path leads through a symbolic link, so the file read would not be the one the path names. Give the path the file is really at.
```

What this means for a deployment:

- **An application root reached through a link is fine.** Many deployments start the app from a folder such as `/srv/app/current`, a link to the release it points at. A relative path is read from the real folder behind that link, so `storage/invoices/2026-0042.pdf` works as it does anywhere.
- **An absolute path must be the file's real path.** `/srv/app/current/storage/invoices/2026-0042.pdf` leads through the `current` link and is refused. Write the path relative to the application's root instead.
- **A `storage/` folder that is itself a link,** to a folder that every release shares, is a link on the way to every file under it, so a relative path through it is refused too. Name such a file by its real path, `/srv/app/shared/storage/invoices/2026-0042.pdf`, with `allowOutsideApplicationRoot: true` when that folder is outside the application's root.

---

## Queued mail

A queued mail is stored as its class and its props, and a queue worker builds it when it sends it ([Queueing mail](./queueing-mail.md)). So:

- **`attachments()` runs in the worker.** A file named by its path is read there, from the worker's own disk, and `embed()`'s image is too.
- **A file named by its path must be on the host that sends.** For a mail sent with `send()` that is the web server. For a queued one it is whichever host runs the queue worker, which in production is often another machine. A file the web server wrote a moment ago, such as an upload, is not on a worker's disk unless the two share one, and the send fails:

  ```
  The attachment "storage/uploads/contract.pdf" cannot be read: no file is at that path on this host. A directory and a symbolic link are not read. A mail is sent by the process that sends it, which for a queued mail is a queue worker, so the file must be on that host.
  ```

- **Bytes cannot be props.** A `Uint8Array` is not plain data, so `queue()` refuses props that hold one. Pass an id in the props, and build the bytes inside `attachments()`, which runs in the worker.

A file that ships with the app, such as a logo under `public/`, is on every host that runs a copy of it. [Production builds](../deployment/production-builds.md) lists what a deploy must ship beside the bundle.

### Files across hosts

When the web server and the workers do not share a disk, keep the file in shared storage, such as an S3 bucket, and read its bytes inside `attachments()`. Nothing is downloaded to disk, and nothing needs cleaning up afterwards.

The mail class injects a contract of the module's own:

```typescript
// modules/Billing/Application/Contracts/InvoiceFilesInterface.ts
export interface InvoiceFilesInterface
{
    /** The invoice's PDF, read from wherever the module keeps it. */
    pdfOf(invoiceNumber: string): Promise<Uint8Array>;
}
```

```typescript
// modules/Billing/Application/Mail/InvoiceMail.ts
import { MailAttachment, text } from 'voltis/mail';
import { MailMessage } from '@shared/Application/Mail/MailMessage';
import type { InvoiceFilesInterface } from '@modules/Billing/Application/Contracts/InvoiceFilesInterface';

type InvoiceMailProps = {
    readonly invoiceNumber: string;
};

export class InvoiceMail extends MailMessage<InvoiceMailProps>
{
    public constructor(private readonly invoiceFiles: InvoiceFilesInterface)
    {
        super();
    }

    public override subject(): string
    {
        return `Invoice ${ this.props.invoiceNumber }`;
    }

    public override text(): string
    {
        return text`
            Your invoice ${ this.props.invoiceNumber } is attached.
        `;
    }

    public override async attachments(): Promise<MailAttachment[]>
    {
        const pdf = await this.invoiceFiles.pdfOf(this.props.invoiceNumber);

        return [
            MailAttachment.fromBytes(pdf, { name: `invoice-${ this.props.invoiceNumber }.pdf`, mediaType: 'application/pdf' }),
        ];
    }
}
```

An adapter in the module's `Infrastructure/` implements the contract over Bun's built-in S3 client, with the bucket and its credentials in the module's own config:

```typescript
// modules/Billing/Infrastructure/Services/S3InvoiceFiles.ts
import { S3Client } from 'bun';
import { config } from 'voltis/config';
import type { InvoiceFilesInterface } from '@modules/Billing/Application/Contracts/InvoiceFilesInterface';

type InvoiceStorageSettings = {
    readonly bucket: string;
    readonly region: string;
    readonly accessKeyId: string;
    readonly secretAccessKey: string;
};

export class S3InvoiceFiles implements InvoiceFilesInterface
{
    private readonly client: S3Client = new S3Client(config.getOrFail<InvoiceStorageSettings>('billing.invoiceStorage'));

    public async pdfOf(invoiceNumber: string): Promise<Uint8Array>
    {
        return await this.client.file(`invoices/${ invoiceNumber }.pdf`).bytes();
    }
}
```

The module's service provider binds the one to the other ([Service providers](../core-concepts/service-providers.md)):

```typescript
// modules/Billing/Infrastructure/Providers/BillingServiceProvider.ts
import { ServiceProvider } from 'voltis/system';
import type { ServiceContainer } from 'voltis/container';
import { S3InvoiceFiles } from '@modules/Billing/Infrastructure/Services/S3InvoiceFiles';

export class BillingServiceProvider extends ServiceProvider
{
    public register(container: ServiceContainer): void
    {
        container.bind('InvoiceFilesInterface', S3InvoiceFiles);
    }
}
```

The worker that sends the mail builds `InvoiceMail` with the adapter, reads the PDF from the bucket, and attaches it. The props hold only the invoice number, so the mail can be queued. Attaching a file straight from a storage disk, with no adapter of the app's own, comes with the Storage module, which is not built yet.

---

## Sizes

The framework sets no limit on an attachment's size. A file is read whole into memory when the mail is sent, and the mail server sets its own limit for a whole email, commonly somewhere between 10 and 25 MB. An attachment grows by about a third on its way, since an email carries a file's bytes as base64 text, so a 15 MB file makes an email of about 20 MB. A mail over the server's limit is refused by the server, as a [`MailRejectedError`](./errors.md) or a [`MailTransportError`](./errors.md), depending on how the server refuses it.

For a large file, put it in storage and link to it from the mail instead, with a signed link that expires ([Signed URLs](../core-concepts/signed-urls.md)).

---

## What is made safe in a name

An attachment's name and media type are each written into a header of the email, so neither may hold anything that could end that header and start another:

- **Direction controls are removed from a name,** so it cannot be made to read as another, such as a name that hides an `.exe` behind something that reads as `.pdf`.
- **Spaces around a name are trimmed.**
- **A name that holds a line break, a control character or broken text is refused,** rather than changed, since the app's own code wrote it.
- **A media type not written as `type/subtype` is refused.**

Each is checked where the attachment is made, so `fromPath()` with a bad `name` throws on the line that gave it.

---

## When a file cannot be used

Every refusal is a [`MailAttachmentError`](./errors.md), whose `problem` says what is wrong. A problem with what the call gave is refused at the call; one with the file on the disk is refused when the mail is sent:

| `problem` | When |
|---|---|
| `invalid-path` | The path is not text, or is empty, at the call; or holds a NUL character, when the mail is sent |
| `invalid-bytes` | `fromBytes()` was given something that is not a `Uint8Array`. At the call |
| `invalid-name` | The name is empty, or holds a line break, a control character or broken text. At the call for a name given, and when the mail is sent for the file's own name |
| `invalid-media-type` | The media type is not written as `type/subtype`. At the call |
| `not-an-attachment` | `attachments()` returned something that is not a list of `MailAttachment`s. When the mail is built |
| `outside-application-root` | The path is outside the application's root folder, and the call did not pass `allowOutsideApplicationRoot: true`. When the mail is sent |
| `missing` | Nothing that can be read is at the path on this host. A directory and a symbolic link count as nothing. When the mail is sent |
| `reached-through-link` | The path leads through a symbolic link. When the mail is sent |
| `unreadable` | The file is there, but reading it failed, such as for want of permission. When the mail is sent |

The type of `problem` is `MailAttachmentProblem`, from `voltis/mail`. A mail that cannot be sent for one of these is a failed mail: `send()` throws, and a queued mail fails its attempt, with [`MailFailedEvent`](./events.md) carrying the reason `error`.

---

## What to watch

- **A queued mail reads its files on the worker's host.** Keep a file every host needs in shared storage, or ship it with the app.
- **A path built from a value stays inside the application's root folder** unless the call allows otherwise. Allow it only for a path the code names in full.
- **An absolute path through a release link is refused.** Write paths relative to the application's root.

---

## Related

- [Mail classes](./mail-classes.md) — where `attachments()` sits among a mail class's methods, and what it injects.
- [Mail views](./mail-views.md) — `embed()` beside the other helpers a mail view has.
- [Designing an email](./designing-an-email.md) — when to embed an image and when to link it.
- [Queueing mail](./queueing-mail.md) — why a queued mail reads its files in the worker, and what its props may hold.
- [Production builds](../deployment/production-builds.md) — the files a deploy ships beside the bundle, the ones mail reads among them.
- [Errors](./errors.md) — `MailAttachmentError` with every problem it names.
