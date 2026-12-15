# Testing mail

`preview()` and the `log` mailer cover testing mail today. `preview()` builds a mail exactly as sending it would, and hands it back without sending it, so a test can check what the mail says. The `log` mailer lets code send for real in a test, with nothing leaving the machine.

`Mail.fake()`, which would record the mail code sends so a test can assert on it, is not available yet. Better test tooling for mail is coming.

---

## A mail's content, with `preview()`

Boot the app, then preview the mail with the props a test gives it:

```typescript
// modules/Accounts/tests/WelcomeMail.test.ts
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { Mail } from 'voltis/mail';
import { createApplication } from '@bootstrap/App';
import { WelcomeMail } from '@modules/Accounts/Application/Mail/WelcomeMail';

const application = createApplication(process.cwd());   // the app's folder, where bun test is run

beforeAll(async () =>
{
    await application.boot();
});

afterAll(async () =>
{
    await application.shutdown();
});

test('the welcome mail greets the new user by name', async () =>
{
    const preview = await Mail.to('ada@example.com').preview(WelcomeMail, { name: 'Ada' });

    expect(preview.subject).toBe('Welcome, Ada');
    expect(preview.to).toEqual([{ address: 'ada@example.com', name: null }]);
    expect(preview.text).toContain('Welcome, Ada.');
});
```

- **The mail is built as `send()` would build it.** The container builds the mail class with its dependencies, its links are built on `app.url`, its attachments are read, and a mail that cannot be built throws the error `send()` would.
- **Nothing is sent.** No mail server is needed, no event is dispatched and no history row is written.
- **What it resolves with** holds the subject, the sender, every recipient list, both bodies, the headers, and the files the mail would carry, each with its name, media type and size ([Previewing mail](./previewing-mail.md)).
- **Boot through `createApplication()`,** from the app's `bootstrap/App.ts`, so the `Mail` facade is bound and the app's config is read, as in production.

---

## Code that sends, with the `log` mailer

A test that runs code which sends or queues mail sends through whatever mailer the app's `.env` names, a real provider included. Keep tests on the `log` mailer with a `.env.test` beside `.env`:

```bash
# .env.test
MAIL_MAILER=log
```

`bun test` runs with `NODE_ENV=test`, so Bun reads `.env.test` over `.env` ([Environment variables — `.env` files](../config/env.md#env-files)). With it:

- **`send()` resolves as if every recipient had taken the mail,** and the mail is written to the log on the `Mail` channel, whole ([Configuration — `log`](./configuration.md#log)).
- **`queue()` on the `sync` queue connection,** which a new app uses, sends inside the call, through the same mailer, so the mail is written to the log before `queue()` resolves.
- **The mail goes through everything `send()` does,** its events and its history row included, so a listener of the app's own runs as it would in production.

---

## Asserting that a mail was sent

Asserting which mail code sent, to whom, without reading the log, needs `Mail.fake()`, which is not available yet. Until it is:

- **Check the mail itself with `preview()`,** as above.
- **Keep the code that decides to send thin,** so the decision rests on values its unit test can check, and the send itself is a single call.

---

## Related

- [Testing your app](../testing/index.md) — what an app can test today, and the testing tools planned for after the MVP.
- [Previewing mail](./previewing-mail.md) — `preview()` in full, and showing a mail on a page of the app's own.
- [Configuration](./configuration.md) — the `log` mailer, and choosing a mailer through `MAIL_MAILER`.
- [Queueing mail](./queueing-mail.md) — how `queue()` behaves on the `sync` connection.
- [Queue — Testing](../queue/testing.md) — testing jobs and queued listeners through a booted app.
- [Environment variables](../config/env.md) — which `.env` files Bun reads, and in what order.
