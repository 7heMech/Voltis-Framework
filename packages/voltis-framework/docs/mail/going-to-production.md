# Going to production

In development, mail needs nothing: the `log` mailer writes each mail to the log, and nothing leaves the machine. In production, mail has to reach real inboxes, from a domain the receiving servers trust, sent by whichever process the app runs it in. This page is what to set up and check before real mail goes out.

---

## The checklist

- [ ] **A provider over SMTP,** with `MAIL_MAILER=smtp` and an encrypted connection. [Send through a provider](#send-through-a-provider).
- [ ] **The sender replaced:** `MAIL_FROM_ADDRESS` on the domain you send from, not the shipped `hello@example.com`. [The sender](#the-sender).
- [ ] **`APP_URL` right in every process that sends,** the queue workers included. [Links and `APP_URL`](#links-and-app_url).
- [ ] **The sending domain's DNS records** set and verified: SPF, DKIM and DMARC. [The domain's DNS records](#the-domains-dns-records).
- [ ] **Retries for mail that must arrive,** and a text body for important mail. [Mail that must arrive](#mail-that-must-arrive).
- [ ] **Queue workers that serve the mail's queue.** [Queue workers](#queue-workers).
- [ ] **The files a mail reads on every host that sends it.** [Files on the hosts that send](#files-on-the-hosts-that-send).
- [ ] **Pooled connections counted** against what the provider allows, where `pool` is on. [Pooled connections](#pooled-connections).
- [ ] **The history table installed,** and its prune running, where the history is on. [The mail history](#the-mail-history).
- [ ] **Something watching for failures** once live. [Once live](#once-live).
- [ ] **One real send through the provider** before launch. [One real send before launch](#one-real-send-before-launch).

---

## Send through a provider

Set the provider's SMTP details in the server's environment, and make the `smtp` mailer the default:

```bash
MAIL_MAILER=smtp
MAIL_HOST=smtp.your-provider.example
MAIL_PORT=587
MAIL_ENCRYPTION=starttls
MAIL_USERNAME=your-username
MAIL_PASSWORD=your-password-or-api-key
```

[Configuration — Sending through a provider](./configuration.md#sending-through-a-provider) says where each of a provider's values goes, with Resend as a worked example. Keep the password or API key out of the repository, in the server's environment ([Config and env in production](../deployment/config-and-env-in-production.md)).

Use `starttls` or `tls`. With `starttls`, a server that offers no upgrade is refused, so nothing is ever sent in plain text, and the server's certificate is always checked. In production (`APP_ENV=production`), the boot warns on the `Mail` channel about settings left over from development, without stopping:

```
The default mailer, 'log', uses the 'log' driver, so no mail leaves this server: each one is written to the log, with its links. Set MAIL_MAILER to a mailer that sends.
```

```
The mailer 'smtp' reaches its mail server with no encryption (encryption: 'none'), so mail and the login cross the network in plain text. Use 'starttls' or 'tls'.
```

The `log` mailer also writes every mail whole, signed links included, to the log, which is one more reason it has no place in production.

---

## The sender

The shipped `from` address, `hello@example.com`, is a placeholder, and nothing warns while it is left as it is. Set the address every mail is from to one on the domain you send from, which the provider has verified:

```bash
MAIL_FROM_ADDRESS=hello@your-domain.example
MAIL_FROM_NAME=Acme
```

A mail's `Message-ID` is made on the same domain, the domain of `mail.from`'s address ([Configuration — `app.url` and mail](./configuration.md#appurl-and-mail)).

---

## Links and `APP_URL`

Every link a mail class or a mail view builds is a full URL on `app.url`, since an inbox has no page a path could be read against. A mail is often built with no request at all, in a queue worker, so the address comes from the config and never from a request.

So `APP_URL` must be the app's public address in **every process that sends mail**: the web server, for mail sent with `send()`, and each queue worker, for the queued mail it delivers. A worker started with another `APP_URL`, or with none, sends links to the wrong host ([URL generation — Links in a mail](../core-concepts/url-generation.md#links-in-a-mail)).

---

## The domain's DNS records

Whether a mail reaches the inbox depends mostly on the provider and the sending domain, not on the app. The receiving servers check these records in the sending domain's DNS:

- **SPF** lists the servers allowed to send mail for the domain, so a receiving server can tell the provider's servers from someone else's.
- **DKIM** publishes a public key. The provider signs each mail with the matching private key, and a receiving server checks the signature, which shows the mail came from the domain and was not changed on the way.
- **DMARC** tells receiving servers what to do with a mail that fails those checks, such as reject it, and where to send reports about the mail they saw.

Your provider gives you the value of each record. Add them in the domain's DNS, and let the provider confirm them before you send.

### DKIM is done by your provider

Voltis does not sign mail itself: your mail provider signs each mail as it relays it, so DKIM works with Voltis as long as these are in place:

- **A provider that signs with your own domain's key.** Most do once you add your domain to them; some sign only with a shared key of their own unless you do. Check that yours supports DKIM for a custom domain.
- **The DKIM record the provider gives you,** added to your domain's DNS: usually a TXT or CNAME record under a name such as `<selector>._domainkey.your-domain.example`. Some providers give more than one.
- **A sender on that same domain.** `MAIL_FROM_ADDRESS`, and any `from()` a mail class returns, use the domain the provider signs for, so DMARC sees the signature match the sender.

The provider's own guide has the exact records and steps. An app that sends through its own mail server, rather than a provider, needs that server to sign; signing inside the app is planned, not built.

---

## Mail that must arrive

**Turn retries on for mail that must arrive.** A queued mail gets one attempt by default, so it is never sent twice, and a mail server that cannot be reached at that moment means the mail is not sent. With more attempts, a mail is tried again after a failure that may pass, and after a temporary refusal:

```typescript
// config/mail.ts, the queue block
queue: {
    connection: null,
    queue: null,
    maxAttempts: 3,
    backoff: Backoff.exponential({ from: Duration.ofMinutes(1), upTo: Duration.ofMinutes(30) }),
},
```

Or per mail class, for the mail that matters most ([Queueing mail](./queueing-mail.md)). The cost is that a mail tried again can arrive twice, when a worker is lost just after the server took it, or a wait runs out after the server had the mail's data. A server that greylists refuses a first mail from a new sender with a temporary `4xx` and accepts it when it is sent again minutes later, so mail to such a server needs more than one attempt and a backoff of minutes.

**Write `text()` as well as `html()` for important mail.** Every mail client can show a text body, whatever it does with HTML, and a mail with only HTML has nothing to fall back on ([Mail classes](./mail-classes.md)).

---

## Queue workers

A queued mail is sent by a queue worker. On the `sync` queue connection a new app uses, `queue()` sends inside the call instead, so the request waits for the mail server. In production, queue mail on a `database` connection with workers running ([Queue — Production](../queue/production.md)).

- **A worker sends a mail only when it serves the mail's queue.** Mail goes on the app's default queue unless the call, the mail class or `mail.queue.queue` names another. A worker started with `--queue` for other queues leaves it waiting ([Queueing mail](./queueing-mail.md)).
- **Each worker host needs the same mail settings** as the web server: the `MAIL_*` variables, `APP_URL`, and `config/mail.ts`.
- **Deploy the same code to the workers as to the web server.** A queued mail names its mail class and its mailer, and a worker that cannot find either, because the class was moved or renamed or the mailer removed since the mail was queued, fails it ([Mail errors](./errors.md#invalidmailclasserror)).

---

## Files on the hosts that send

An attachment named by its path, and an image a mail view embeds, are read when the mail is sent, by the process that sends it: the web server for a `send()`, and a queue worker for a queued mail. The production bundle does not hold them, so each must be on the disk of every host that sends ([Production builds](../deployment/production-builds.md)).

- **A relative path is read from the application's root folder,** and a file outside it is refused unless the call passes `allowOutsideApplicationRoot: true`.
- **A path that leads through a symbolic link is refused.** An app whose root folder is reached through a link, such as a current-release link, is fine. A `storage/` folder that is itself a link to a shared folder is not: name the file by its real path.
- **When the web server and the workers do not share a disk,** keep the file in shared storage, such as an S3 bucket, read its bytes inside the mail class's `attachments()`, which runs on the host that sends, and attach them with `MailAttachment.fromBytes()`. Nothing is written to disk, and nothing needs cleaning up.

[Attachments and images](./attachments-and-images.md) has the rules, and the bucket example in full.

---

## Pooled connections

With `pool: true`, a mailer keeps its connections to the mail server open between sends ([Configuration — Keeping connections open](./configuration.md#keeping-connections-open-pool)). Each process that sends mail keeps its own, on its main thread: the web server for the mail it sends with `send()`, and each queue worker for the mail it delivers. Nothing is shared between processes, so three workers hold up to three sets, and each set is up to five connections per mailer. Count that against any limit your provider sets on open connections, and leave `pool` off for an app that sends a mail now and then.

The connections open at a process's first send and close when it shuts down.

---

## The mail history

Where the history is on:

- **Install the table before turning the history on,** with `bun voltis mail:install-table`, run against the production database. The boot does not check the table, and until it exists every row is logged as unwritten.
- **Make sure something prunes it.** The hourly prune is scheduled only when its queue connection uses the `database` driver. On a `sync` connection nothing prunes it, and nothing warns: run `bun voltis mail:prune` from cron instead.

[The mail history](./mail-history.md) has both in full.

---

## Once live

- **Listen for `MailFailedEvent`,** and alert on it, with its `reason` and `errorMessage` ([Events](./events.md)). It is dispatched once a mail will not be sent: a failed `send()`, or a queued mail's last attempt.
- **Watch the failed jobs table.** A queued mail that failed stays there, and `bun voltis queue:failed` lists it. `bun voltis queue:retry` sends it again, and a mail with one attempt needs `--force`, since the queue cannot tell whether it was sent ([Inspecting the queue](../queue/inspecting-the-queue.md)).
- **Read the `Mail` log channel.** It carries a warning for a mail the server refused for some of its recipients, and an error for a history row that could not be written ([Logging — Channels](../logging/index.md#channels)).
- **Read the mail history,** where it is on, for what became of one mail by its message id.

---

## One real send before launch

Send one mail through the real provider, from a production host, to an inbox you can read, and once more from a queue worker. It checks the login, the encryption, the sender, the links and the domain's records together, which no local test can, and shows whether the mail lands in the inbox or in the spam folder. Look at the mail in a real mail client: [Previewing mail](./previewing-mail.md) shows what the mail holds, but not what each client makes of it.

---

## Related

- [Configuration](./configuration.md) — every setting this page names, and what the boot checks.
- [Queueing mail](./queueing-mail.md) — retries, refusals and the queue a mail goes on.
- [Attachments and images](./attachments-and-images.md) — files across hosts, the root folder and symbolic links.
- [The mail history](./mail-history.md) — installing the table and pruning it.
- [Queue — Production](../queue/production.md) — running workers, deploys and capacity.
- [Config and env in production](../deployment/config-and-env-in-production.md) — the deployment checklist and secrets.
