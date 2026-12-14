# Mail errors

Everything the Mail module cannot do is thrown as a `MailError`, from `voltis/mail`: a config it cannot use, a mail it cannot build, a mail server that cannot be reached or refuses a mail, a mail the queue cannot carry, a history table it cannot use. Each is a mechanism failure, not a business rule, so the family extends `Error` directly rather than `DomainException` or `AppException`.

Every class is exported from `voltis/mail`, has a stable `code` and a `displayName`, and takes an optional `{ cause }`. Branch on the class or on `code`, never on the message, which is written for people.

A config error names the setting and never its value, so a password written under the wrong key never reaches a log through one. An address error names the field and never the address, which the error carries on a field of its own. A refusal or a failure from a mail server ends with the server's own words, which can name the recipient it refused.

---

## When each is met

- **At boot,** a config error fails the boot, before the server accepts a request or a worker takes a job.
- **At the call,** `send()`, `queue()` and `preview()` reject with the error, so the code that called them can catch it.
  - **A call refused before its mail is built** sends nothing, dispatches no event and writes no history row: an address given on the call that cannot be used, an unknown mailer, a mail class that cannot be used, a `send()` inside a transaction, after the shutdown or from work that outlived its request, and anything `queue()` cannot carry.
  - **A `send()` whose mail fails as it is built, or that its mailer cannot hand on,** is a failed mail: its history row is written and a [`MailFailedEvent`](./events.md) dispatched, and then the error is thrown.
- **During a queued mail's attempt,** in a queue worker, a failure goes through the job's exception chain. The framework's own handler for mail fails a permanent refusal (a [`MailRejectedError`](#mailrejectederror) whose `isPermanent` is `true`) at once, whatever attempts the mail has left. Every other failure passes on to the mappings in the app's `bootstrap/JobKernel.ts`, then to the default, which retries while the mail has attempts left and then fails it ([Queueing mail](./queueing-mail.md)).
- **In a command,** such as `mail:install-table`, a failure ends the command with its message.

### Catching them

```typescript
// modules/Accounts/Application/Actions/SendWelcome/SendWelcomeHandler.ts
import { MailManager, MailRejectedError } from 'voltis/mail';
import { Handler } from '@shared/Application/Handlers/Handler';
import type { SendWelcomeAction } from './SendWelcomeAction';
import { WelcomeMail } from '@modules/Accounts/Application/Mail/WelcomeMail';

export class SendWelcomeHandler extends Handler
{
    public constructor(private readonly mail: MailManager)
    {
        super();
    }

    public async handle(action: SendWelcomeAction): Promise<boolean>
    {
        try
        {
            await this.mail.to(action.email).send(WelcomeMail, { name: action.name });

            return true;
        }
        catch (error)
        {
            if (error instanceof MailRejectedError && error.isPermanent)
            {
                return false;
            }

            throw error;
        }
    }
}
```

`MailError` names the whole family in an exception-handler mapping, `{ exceptions: [MailError], handler: … }`, and a more specific class mapped beside it wins ([Exception handling — Dispatch rule](../core-concepts/exception-handling.md#dispatch-rule-closest-registered-ancestor-wins)).

### When nothing catches one

| Where | What happens |
|---|---|
| A request | The default handler logs the error and answers `500 Internal Server Error`, with no word of the message sent to the visitor |
| A command | The console's default handler writes `<ErrorName>: <message>` to standard error, and the command exits with code `1` |
| A queued mail's attempt | The attempt fails through the job's exception chain, as above. Once the mail will not be tried again, a [`MailFailedEvent`](./events.md) is dispatched and its history row written |

---

## The family base

### `MailError`

| | |
|---|---|
| Import | `voltis/mail` |
| Extends | `Error` |
| `code` | abstract: every class carries its own stable literal, starting `mail-` |
| Fires when | Never itself. It is the base to name in a mapping, or in `instanceof`, for every mail error |

---

## Configuration

These fail the boot, apart from `UnknownMailerError`, which a call meets.

### `MailConfigMissingError`

| | |
|---|---|
| `code` | `"mail-config-missing"` |
| Fields | `missingKey: string`: `mail.default` or `mail.mailers` |
| Fires when | `config/mail.ts` is missing, or does not export the default mailer's name and the mailers. Nothing stands in for the file, so an app that lost it does not send its mail through a mailer it never chose |

```
Required Mail config key 'mail.default' is not set. The Mail module needs a 'config/mail.ts' file in your app, exporting at least the default mailer's name and the mailers. A new app made with 'bun create voltis' has a complete 'config/mail.ts', as does the starter in the Voltis repository: https://github.com/PointOneLabs/Voltis-Framework/blob/voltis@<version>/packages/create-voltis/template/config/mail.ts. Copy the missing setting from it, or the whole file if your app has none, then start the app again.
```

**Resolution:** restore `config/mail.ts` ([Configuration](./configuration.md)).

### `MailConfigInvalidError`

| | |
|---|---|
| `code` | `"mail-config-invalid"` |
| Fields | `configKeyPath: string`: the setting, such as `mail.mailers.smtp.port` |
| Fires when | A setting is present but wrong: a `default` that names no mailer, a driver that is neither `smtp` nor `log`, a host with spaces, a port out of range, a password with no username, an encryption mode or a wait outside its domain, a `from` that is not an address, a queue option outside its domain, a history table name that is not a plain identifier or is too long, or, with the history on, a database or queue connection the other config files do not declare |

```
Mail config value 'mail.mailers.smtp.port' is invalid: must be a whole number from 1 to 65535. Fix it in your app's config and reboot.
```

The message never repeats a value, apart from a database or queue connection name that `config/database.ts` or `config/queue.ts` does not declare, so a password written under the wrong key never reaches a log through it.

**Resolution:** correct the setting the message names ([Configuration — What the boot checks](./configuration.md#what-the-boot-checks)).

### `UnknownMailerError`

| | |
|---|---|
| `code` | `"mail-unknown-mailer"` |
| Fields | `mailerName: string`; `declaredMailerNames: readonly string[]` |
| Fires when | `Mail.mailer(name)` names a mailer `config/mail.ts` does not declare. In a queue worker, a queued mail names a mailer that has been removed from `config/mail.ts` since it was queued |

```
No mailer is named 'postmark'. config/mail.ts declares: smtp, log.
```

**Resolution:** name a declared mailer, or declare the one you meant. For a queued mail, restore the mailer, or queue the mail again.

---

## Addressing and content

These are met at the call, as the mail is put together, and for a queued mail in the worker too, which builds the mail again.

### `InvalidMailAddressError`

| | |
|---|---|
| `code` | `"mail-invalid-address"` |
| Fields | `field: string`: where the address was given, such as `to`, `cc` or `from`; `invalidAddress: unknown`: what was given, which is not part of the message and which a log never writes |
| Fires when | An address is not one an email can be sent to or from: not text, empty, longer than the 254 bytes a mail server takes, not shaped like `name@domain`, or holding a space, a line break or a character outside ASCII. Also a name beside it that is not text, or holds a lone surrogate |

```
The 'to' address of a mail is not usable: it is not shaped like an email address (name@domain), or it holds a space, a line break or a character outside ASCII, none of which an address sent to can hold.
```

The address is often a visitor's, and may be the whole of an attack, so the message never repeats it.

**Resolution:** check the address before it reaches the mail, with the validation rules of the request that brought it in.

### `InvalidMailHeaderError`

| | |
|---|---|
| `code` | `"mail-invalid-header"` |
| Fields | `headerName: string` |
| Fires when | A custom header from `headers()`, or an inline mail's `headers`, cannot be written: its name is not letters, digits and hyphens, it is a header the framework writes itself, or its value is not text, is empty, or holds a line break, a control character or a lone surrogate, any of which could start a second header |

```
The header 'Reply-To' of a mail cannot be written: it is one the framework writes itself. Set it with replyTo().
```

The headers the framework writes itself, each with the way a mail sets it: `From` and `Sender` (`from()`), `To`, `Cc` and `Bcc` (`to()`, `cc()`, `bcc()`), `Reply-To` (`replyTo()`), `Subject` (the mail's subject), `Date`, `Message-ID`, `MIME-Version`, `Content-Type` and `Content-Transfer-Encoding`. Names are compared without regard to case.

**Resolution:** set the header the way the message says, or write the value on one line.

### `InvalidPlainTextValueError`

| | |
|---|---|
| `code` | `"mail-invalid-plain-text-value"` |
| Fields | `valueIndex: number`: which of the template's values, counted from zero |
| Fires when | A value in a `` text`…` `` body is not text or a finite number: an object, an array, `null`, `undefined`, a boolean, a function, a Promise, `NaN` or an infinity, each of which would otherwise be written as words such as `[object Object]` into an email that is then sent; or text holding a lone surrogate, which has no UTF-8 form |

```
A value in a text`…` body is null, near "Your order ". A value there is text or a number. Write an empty string to leave a place blank.
```

**Resolution:** pass the text you meant, or `''` for a blank ([Mail classes](./mail-classes.md)).

### `MailContentError`

| | |
|---|---|
| `code` | `"mail-content"` |
| Fields | `problem: MailContentProblem`; `mailName: string`: `The mail '<Class>'`, or `An inline mail` |
| Fires when | A mail cannot be built from what it was given |

```
The mail 'WelcomeMail' cannot be sent: nothing says who it is from. Set mail.from in config/mail.ts, or name a sender with from().
```

| `problem` | Fires when | Resolution |
|---|---|---|
| `empty-subject` | The subject is empty once direction controls are removed, line breaks and control characters made spaces, and its ends trimmed | Give the mail a subject |
| `invalid-subject` | The subject is not text | Return text from `subject()` |
| `no-body` | The mail has neither an HTML body nor a text body | Give it `html()`, `text()` or both |
| `invalid-html-body` | `html()`, or an inline mail's `html`, is not a mail view or an `html` template | Return a mail view |
| `invalid-text-body` | `text()`, or an inline mail's `text`, is not text, or is empty | Return text, or leave `text()` out |
| `malformed-text` | The subject or a body holds a lone surrogate, which cannot be encoded as UTF-8 without changing it | Find where the broken text comes from |
| `no-recipient` | Nobody is named in `to`, `cc` or `bcc` | Name a recipient |
| `no-sender` | Neither the call, the mail nor `mail.from` names a sender | Set `mail.from`, or call `from()` |
| `invalid-inline-mail` | What was handed to `send()` in place of a mail class is not an object describing a mail | Pass a mail class and its props, or `{ subject, text }` |

The type of `problem` is `MailContentProblem`, exported from `voltis/mail` as a type: compare it with the literals above, as in `error.problem === 'no-sender'`.

### `InvalidMailClassError`

| | |
|---|---|
| `code` | `"mail-invalid-class"` |
| Fields | `className: string`; `reason: InvalidMailClassReason` |
| Fires when | What was handed to `send()`, `queue()` or `preview()` as a mail class cannot be built and sent as one, or, in a queue worker, the class a queued mail names can no longer be found |

```
The mail class 'WelcomeMail' is not exported from its file, so a built app could not find it. Export it by name.
```

| `reason` | Fires when | Resolution |
|---|---|---|
| `not-a-mail-class` | It is not a class that extends `MailMessage` | Extend the app's `@shared/Application/Mail/MailMessage` |
| `instance` | A mail was built with `new` and handed over. The framework builds a mail class itself, so it can be given its dependencies | Pass the class and its props: `send(WelcomeMail, { name })` |
| `not-transient` | The class is bound as a singleton or request-scoped, and one instance cannot hold each mail's props | Remove the binding, or bind it as transient |
| `unexported` | Its file does not export it, so a built app could not find it | Declare it as `export class` |
| `unscanned` | It is declared outside the folders the app's classes are read from | Declare it in a file of its own under `modules/` or `shared/` |
| `ambiguous` | More than one class of its name was found, and a mail class is found by its own place | Give one of them another name |
| `no-longer-found` | A queued mail names a class the worker's code does not have where the mail was queued from: it was moved, renamed or removed since, or the worker runs older code than the process that queued it | Queue the mail again; deploy workers with the code that queues |

`InvalidMailClassReason` is exported from `voltis/mail` as a type.

### `MailAttachmentError`

| | |
|---|---|
| `code` | `"mail-attachment"` |
| Fields | `problem: MailAttachmentProblem` |
| Fires when | A file a mail carries cannot be used: an attachment, or an image a mail view embeds |

```
The attachment "storage/invoices/2026-0042.pdf" cannot be read: no file is at that path on this host. A directory and a symbolic link are not read. A mail is sent by the process that sends it, which for a queued mail is a queue worker, so the file must be on that host.
```

| `problem` | Fires when | Resolution |
|---|---|---|
| `not-an-attachment` | `attachments()` gave something that is not an array of `MailAttachment` | Make each with `MailAttachment.fromPath()` or `fromBytes()` |
| `invalid-path` | A path is not text, or is empty | Pass the path as text |
| `outside-application-root` | The path is outside the application's root folder, and the call did not pass `allowOutsideApplicationRoot: true` | Keep the file inside the app, or pass the option on purpose |
| `missing` | Nothing that can be read is at the path on this host. A directory and a symbolic link count as nothing | Put the file on every host that sends, a queue worker's included |
| `reached-through-link` | The path leads through a symbolic link, so the file read would not be the one the path names | Give the path the file is really at |
| `unreadable` | The file is there, but reading it failed; the system's reason follows | Check the file's permissions |
| `invalid-bytes` | Content given in memory is not a `Uint8Array` | Encode text with `new TextEncoder().encode(text)` |
| `invalid-name` | A file's name is empty, or holds a line break, a control character or a lone surrogate | Give it a name on one line |
| `invalid-media-type` | The media type is not written as `type/subtype` with nothing after it | Write it as `application/pdf` is |

`MailAttachmentProblem` is exported from `voltis/mail` as a type. [Attachments and images](./attachments-and-images.md) has the rules each of these keeps.

### `MailHelperUnavailableError`

| | |
|---|---|
| `code` | `"mail-helper-unavailable"` |
| Fields | `helperName: string` |
| Fires when | A helper of a mail class or a mail view is called where it has nothing to read from: a link helper in a mail class's constructor, or in a mail built with `new`; a link helper in an app with no HTTP module, which is what knows the routes and the address; and an HTML body sent from an app with no View module, with `helperName` `'html'`. A mail view the app renders itself, outside a mail, fails with `ViewKindMismatchError` or `ViewHelperUnavailableError` from `voltis/view` instead |

```
The mail helper 'route()' cannot be used here: the mail is not ready to build links yet. A link helper works only inside subject(), html(), text() and the mail's other methods, which the framework calls after it has built the mail. This happens when the helper is called in the mail's constructor, or when the mail was built with new. Move the call into one of those methods, and send the mail as send(MailClass, props).
```

**Resolution:** call the helper from one of the mail's own methods, or from the view's `render()`, and let the framework build and render the mail.

---

## Sending

These are met by `send()`, or by a queued mail's attempt in the worker.

### `MailTransportError`

| | |
|---|---|
| `code` | `"mail-transport"` |
| Fields | `mailerName: string`; `transportCode: string \| null`: the mailer's own short code for what happened, such as `ETIMEDOUT`, `ESOCKET` or `EAUTH`, or `null` when it gave none |
| Fires when | A send ended without the mail server judging the mail: the server could not be reached or found; the encrypted connection could not be made, its certificate among the reasons; the server refused the connection when it greeted the mailer; a wait ran out; the server refused the login; the server wanted a login or an encrypted connection before it would take any mail (a `530` reply to `MAIL FROM`); the connection closed during the send; a pooled mailer was closed while the send waited for a free connection; or the caller's abort signal stopped the send |

```
The mailer 'smtp' could not hand a mail to its mail server (ESOCKET): connect ECONNREFUSED 127.0.0.1:1
```

The message ends with the mailer's own words, on one line and cut short at 300 characters. A password is only ever sent to the server and never echoed by it, so these words never hold one.

None of these is the server's judgement of the mail, so the same mail may be accepted later, and a queued mail with attempts left is tried again. **A send that stopped after the server had taken the mail's data,** through a wait that ran out, a closed connection or the abort signal, may still have been accepted, so a mail tried again after one can arrive twice ([Queueing mail](./queueing-mail.md)).

**Resolution:** check the host, port, encryption and login in `.env` against the provider's settings, and that the server is reachable from the host that sends.

### `MailRejectedError`

| | |
|---|---|
| `code` | `"mail-rejected"` |
| Fields | `mailerName: string`; `rejectedAddresses: readonly string[]`: the recipients the server refused, which a log never writes; `responseCode: number \| null`: the server's reply code, such as `550`, when it gave one; `isPermanent: boolean` |
| Fires when | The mail server was reached and refused the mail: it accepted none of the recipients, or it refused the message itself |

```
The mail server of the mailer 'smtp' refused a mail (550): <the mail server's own words>
```

```
The mail server of the mailer 'smtp' refused a mail (451), and said the refusal is temporary: <the mail server's own words>
```

**`isPermanent` says whether the refusal is final.** A `5xx` reply, such as `550` for a mailbox that does not exist, is: the server would refuse the same mail again. A `4xx` reply, such as `451` from a server that greylists, means the server may accept the same mail when it is sent again later. With no reply code to read, a refusal is taken as permanent. When several recipients were refused, a `4xx` for any of them makes the whole refusal temporary.

- **A queued mail refused permanently is not tried again,** whatever attempts it has left. One refused temporarily is tried again while it has attempts left, which is why a mail that goes through a greylisting server needs `maxAttempts` above one, and a backoff of minutes ([Queueing mail](./queueing-mail.md)).
- **A `send()` caller reads `isPermanent`** to decide whether trying again later could help.
- **A mail the server took for some recipients and refused for others is sent,** not refused: `send()` resolves, its `rejected` lists the others, and a warning is logged on the `Mail` channel. It is not tried again.

**Resolution:** for a permanent refusal, correct or stop using the address. For a temporary one, give the mail more attempts.

### `MailInTransactionError`

| | |
|---|---|
| `code` | `"mail-in-transaction"` |
| Fields | `mailName: string`; `placement: string`: what the database reported about the transactions around the call: `joinable` or `after-commit` for one open around it, `manual-handle-open` for a `beginTransaction()` handle open in the request, `settled` for code a transaction started and left running |
| Fires when | `send()` is called while a database transaction is open around the call. A mail that has been sent cannot be taken back, so it would tell its reader about work the transaction may yet roll back |

```
The mail 'OrderShippedMail' cannot be sent with send() here: a database transaction is open around the call (the database reports 'joinable'), and a mail that has been sent cannot be taken back if the transaction rolls back. Use queue(), which sends the mail only if the transaction commits, or send it from transactional()'s afterCommit option.
```

The message says what to do for each `placement`. **Resolution:** queue the mail, or send it once the transaction has committed ([Mail and transactions](./mail-and-transactions.md)).

### `MailClosedError`

| | |
|---|---|
| `code` | `"mail-closed"` |
| Fields | `mailName: string` |
| Fires when | A mail is sent, queued or previewed after the application has begun to shut down, and the Mail module has closed its connections |

```
The mail 'WelcomeMail' cannot be sent, queued or previewed: the application is shutting down, and the Mail module has closed its connections to the mail server.
```

**Resolution:** send mail from work the application awaits, so it finishes before the shutdown closes the mailers ([Shutdown](../system/shutdown.md)).

---

## Queueing

These are met by `queue()`, apart from `QueuedMailPayloadError`, which a worker meets.

### `MailQueueUnavailableError`

| | |
|---|---|
| `code` | `"mail-queue-unavailable"` |
| Fields | `mailName: string` |
| Fires when | `queue()` is called in an application booted without the Queue module, which is what stores a queued mail and sends it later. `send()` still works there |

```
The mail 'WelcomeMail' cannot be queued: this application has no Queue module, which is what stores a queued mail and sends it later. Send it now with send().
```

### `InvalidMailQueueOptionError`

| | |
|---|---|
| `code` | `"mail-queue-option-invalid"` |
| Fields | `mailName: string`; `option: string` |
| Fires when | An option is outside what a queued mail can take: one the call passed, or a static the mail class declares. Also an option name that is not one of `delay`, `queue`, `connection`, `maxAttempts` and `backoff` |

```
The mail 'InvoiceMail' cannot be queued: its 'maxAttempts' option (declared on its class) must be a whole number from 1 to 2147483646.
```

`(declared on its class)` appears when the value is the mail class's own.

A `connection` whose name `config/queue.ts` does not declare is refused by the queue as it looks the connection up, still inside the `queue()` call. The refusal names the mail, the name it was given and the connections that are declared, and holds the queue's own `UnknownQueueConnectionError` as its `cause`:

```
The mail 'InvoiceMail' cannot be queued: its 'connection' option names a connection config/queue.ts does not declare. No queue connection named 'reprots' is configured. Configured connections: database, sync.
```

`mail.queue.connection` in `config/mail.ts` is checked against `config/queue.ts` at boot instead, with [`MailConfigInvalidError`](#mailconfiginvaliderror).

### `UnqueueableMailError`

| | |
|---|---|
| `code` | `"mail-unqueueable"` |
| Fields | `mailName: string`; `reason: UnqueueableMailReason` |
| Fires when | A mail `send()` would take, but the queue cannot carry. A queued mail is stored as its class and props, or as an inline mail's subject and text, and built again by the worker that sends it, so everything stored must be plain data |

```
An inline mail cannot be queued: an inline mail with an HTML body cannot be stored in the queue. Give the mail a class, which the worker builds, or queue it with a text body alone.
```

| `reason` | Fires when | Resolution |
|---|---|---|
| `props-not-plain-data` | The mail class's props hold something the queue cannot store, such as a class instance or bytes. The message names where | Pass ids and plain values, and load the rest in the mail class |
| `inline-html-body` | An inline mail has an HTML body | Give the mail a class |
| `inline-attachments` | An inline mail has attachments | Give the mail a class, whose `attachments()` the worker calls |
| `inline-no-text-body` | An inline mail has no text body, which is all of an inline mail's content the queue stores | Give it a text body |

`UnqueueableMailReason` is exported from `voltis/mail` as a type.

### `QueuedMailPayloadError`

| | |
|---|---|
| `code` | `"mail-queued-payload-invalid"` |
| Fields | `field: string`: what in the stored data was wrong, such as `messageId` or `mail.className` |
| Fires when | In a queue worker, a queued mail's stored data is not what `queue()` writes, so the mail cannot be built from it: the row was written by other code, edited by hand, or queued by a newer version of the application |

```
A queued mail cannot be sent: 'version' in its stored data is not a form this version of the framework reads. The data is not what queue() writes, so other code wrote the row, it was edited by hand, or a newer version of the application queued it.
```

The job fails as any other does, and its row stays in the failed jobs table. When the mail will not be tried again, it is still reported as a failed mail, with a `MailFailedEvent` and a history row, if the facts that name it can be read: its message id, its mailer, its class's name, its recipients and its sender. When one of those cannot be read either, nothing can name the mail, so it is logged instead, once, as an error on the `Mail` channel naming the job's id and the field, and no event is dispatched and no history row is written.

**Resolution:** deploy the same code to every process that queues mail and every worker, and queue the mail again.

---

## The mail history

### `MailHistoryTableMismatchError`

| | |
|---|---|
| `code` | `"mail-history-table-mismatch"` |
| Fields | `tableName: string`; `schemaName: string`: the schema what was found is in; `relationKind: string`: `table` for a table of another shape, or `view`, `sequence` and the like; `missingColumns: readonly string[]`: the columns the history writes that the table lacks, or none for a relation that is not a table |
| Fires when | `mail:install-table` finds that the history's table name reaches, on the connection's search path, a table of another shape or a relation that is not a table. Nothing is changed |

```
The mail history cannot use 'public.mail_history', which its table name 'mail_history' reaches on the search path: it is not in the shape the mail history needs, since it lacks the columns subject, sender. Nothing was changed. Bring the table back to that shape, which 'bun voltis mail:install-table --print' shows, give the mail history another table with the setting mail.history.table, or drop 'public.mail_history' and run 'bun voltis mail:install-table' again, which loses the rows it holds.
```

Every name the message advises acting on carries its schema, so a `drop` it advises reaches the relation that was found and no other. When that is in a schema other than the one the install creates tables in, the message says so, and why nothing is created there.

**Resolution:** as the message says ([The mail history — Installing the table](./mail-history.md#installing-the-table)).

### `MailHistoryTableMissingError`

| | |
|---|---|
| `code` | `"mail-history-table-missing"` |
| Fields | `tableName: string` |
| Fires when | A statement that needs the history's table finds it missing: `mail:prune`, and the hourly prune. A send never throws it: a row that cannot be written is logged on the `Mail` channel, and the mail goes on |

```
The mail history table 'mail_history' does not exist. Create it with 'bun voltis mail:install-table', or set mail.history.enabled to false if this app keeps no mail history.
```

---

## Errors other modules raise for mail

| Error | When it concerns mail | Where it is documented |
|---|---|---|
| `ViewKindMismatchError` | A page's view placed in a mail view, or a mail view placed in a page | [View errors](../views/errors.md) |
| `InvalidStyleDeclarationError` | A value `styles()` refuses in a mail view | [View errors](../views/errors.md) |
| `TemplatePositionError` | A value written where no value can be written safely, such as straight into a `style` attribute instead of through `styles()` | [View errors](../views/errors.md) |
| `UnrenderableValueError` | A mail view writes an empty address, or a relative one, into a URL attribute: a mail is read in an inbox, which has no page a path could be read against | [View errors](../views/errors.md) |
| `InvalidApplicationUrlError` | A link helper builds a link while `app.url` is `''`. Every link in a mail is a full URL, so a mail cannot be built with no address | [URL generation](../core-concepts/url-generation.md#when-appurl-cannot-be-used) |
| `RequestScopeEndedError` | `send()`, `queue()` or `preview()` called from work that outlived its request. Its message begins `The send of the mail '<Class>'`, `The queueing of …` or `The preview of …` | [Events errors](../events/errors.md#requestscopeendederror) |
| `QueuePushInManualTransactionError` | `queue()` called while a `beginTransaction()` handle is open | [Queue errors](../queue/errors.md#queuepushinmanualtransactionerror) |
| `TransactionSettledError` | `queue()` called by work a transaction started and left running, once that transaction has settled | [Database errors](../database/errors.md#transactionsettlederror) |
| `SearchPathSchemaMissingError` | `mail:install-table` finds the first schema the connection's search path names is one the connection cannot use | [Database errors](../database/errors.md#searchpathschemamissingerror) |
| `NoCreationSchemaError` | `mail:install-table` would create the table, but no schema on the search path exists | [Database errors](../database/errors.md#nocreationschemaerror) |
| `JobTimedOutError` | A queued mail's attempt passed its timeout. The mail may have been sent, so it is reported as `outcome-unknown`, and the event's `errorMessage` and the history row's `error` say so in the Mail module's own words, below | [Queue errors](../queue/errors.md#jobtimedouterror) |
| `JobWorkerLostError` | The worker sending a queued mail was lost. After a worker that had started the mail, it is reported as `outcome-unknown` | [Queue errors](../queue/errors.md#jobworkerlosterror) |
| `EnvValidationError` | A `MAIL_*` variable set to an empty value | [Environment variables](../config/env.md#validation-errors) |

The words a timed-out attempt is reported with:

```
Whether the mail was sent is not known: the attempt sending it passed its timeout of 30000ms before it finished, and the mail server may already have taken the mail.
```

---

## Codes

| `code` | Class |
|---|---|
| `mail-attachment` | `MailAttachmentError` |
| `mail-closed` | `MailClosedError` |
| `mail-config-invalid` | `MailConfigInvalidError` |
| `mail-config-missing` | `MailConfigMissingError` |
| `mail-content` | `MailContentError` |
| `mail-helper-unavailable` | `MailHelperUnavailableError` |
| `mail-history-table-mismatch` | `MailHistoryTableMismatchError` |
| `mail-history-table-missing` | `MailHistoryTableMissingError` |
| `mail-in-transaction` | `MailInTransactionError` |
| `mail-invalid-address` | `InvalidMailAddressError` |
| `mail-invalid-class` | `InvalidMailClassError` |
| `mail-invalid-header` | `InvalidMailHeaderError` |
| `mail-invalid-plain-text-value` | `InvalidPlainTextValueError` |
| `mail-queue-option-invalid` | `InvalidMailQueueOptionError` |
| `mail-queue-unavailable` | `MailQueueUnavailableError` |
| `mail-queued-payload-invalid` | `QueuedMailPayloadError` |
| `mail-rejected` | `MailRejectedError` |
| `mail-transport` | `MailTransportError` |
| `mail-unknown-mailer` | `UnknownMailerError` |
| `mail-unqueueable` | `UnqueueableMailError` |

Every class is imported from `voltis/mail`.

---

## Related

- [Configuration](./configuration.md) — the settings the config errors name, and what the boot checks.
- [Queueing mail](./queueing-mail.md) — retries, permanent and temporary refusals, and the outcomes that are not known.
- [Mail and transactions](./mail-and-transactions.md) — why `send()` is refused inside a transaction, and what to do instead.
- [Attachments and images](./attachments-and-images.md) — the rules behind each `MailAttachmentError`.
- [The mail history](./mail-history.md) — the table, its install and the errors it meets.
- [Exception handling](../core-concepts/exception-handling.md) — mapping a handler to `MailError` or one of its classes.
