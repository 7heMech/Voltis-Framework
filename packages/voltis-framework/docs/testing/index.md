# Testing your app

**Not yet implemented.** Voltis does not yet give an app tools for its own tests: there is no harness that boots your app for a test, no fakes for the queue, events or mail, no factories for test data, and no helper that signs a user in. A testing module for apps is planned for after the MVP.

Until it lands, an app tests itself with Bun's own test runner, and most of an app's code needs none of those tools. This page says what works today, and what is still to come.

---

## What is planned

The testing module for apps will bring:

- **A test harness** that boots your app for a test and shuts it down after it.
- **Fakes** that record what your code asked for instead of doing it, with assertions on what they recorded: `Queue.fake()` for jobs, `Events.fake()` for events and `Mail.fake()` for mail.
- **Factories** that build test data for your tables and entities.
- **Helpers for users and sessions:** signing a user in for a test, and giving a test request a session.
- **A set place for each module's tests.**

---

## Until then: Bun's test runner

Bun runs every file named `*.test.ts` under the folder it is run in:

```bash
bun test
```

Write tests with `bun:test` (`test`, `expect`, `describe`, `beforeAll` and the rest). The app's import aliases, such as `@modules/*` and `@shared/*`, and the `voltis/*` paths work in a test as they do in the app.

**Where tests go.** Keep a module's tests in a `tests/` folder inside it, such as `modules/Orders/tests/`. The framework's scans leave out every `tests/` folder and every file named `*.test.ts` or `*.spec.ts`, so a test is never taken for one of your app's classes or commands, and is never part of a build.

### Code that needs nothing booted

Most of an app's code tests as plain classes:

- **Domain classes** are plain classes with no IO.
- **A handler** commits nothing outside a request, so it tests over an in-memory implementation of its contract ([The application layer — Testing a handler](../core-concepts/application-layer.md#testing-a-handler)).
- **Listeners and jobs** are classes with a constructor and a `handle()` method: build one with fakes of your own, and call it.

```typescript
// modules/Orders/tests/Order.test.ts
import { expect, test } from 'bun:test';

import { Order } from '@modules/Orders/Domain/Entities/Order';
import { EmptyOrderException } from '@modules/Orders/Domain/Exceptions/EmptyOrderException';

test('an order needs at least one line', () => {
    expect(() => Order.place(7, [])).toThrow(EmptyOrderException);
});
```

### Code that needs the app

Which listeners hear an event, what a commit writes, and anything that reads the app's config need the app itself. A test boots it with the app's own `createApplication()`, from `bootstrap/App.ts`, and shuts it down after:

```typescript
// modules/Orders/tests/PlaceOrder.test.ts
import { afterAll, beforeAll } from 'bun:test';

import { createApplication } from '@bootstrap/App';

const app = createApplication(process.cwd());   // the app's folder, where bun test is run

beforeAll(async () => {
    await app.boot();
});

afterAll(async () => {
    await app.shutdown();
});
```

- **A booted app reads your `.env`** like any other run, so it reaches the database, mailer and queue connection that file names. `bun test` reads a `.env.test` over `.env` ([Environment variables — `.env` files](../config/env.md#env-files)): name a database of the tests' own there, and keep mail on the `log` mailer ([Testing mail](../mail/testing.md#code-that-sends-with-the-log-mailer)).
- **Work a test runs itself,** such as calling a handler it resolved from `app.container`, runs outside any request, where a commit writes nothing. Run it inside `app.container.runInScope()`, which gives it a request scope and a unit of work of its own ([Where state lives — Out-of-band work](../database/orm/where-state-lives.md#out-of-band-work--containerruninscope)).

Each module's own testing page shows what can be tested today, and how: [Events](../events/testing.md), [Jobs and queues](../queue/testing.md), [Mail](../mail/testing.md), [Sessions](../session/testing.md) and [Authentication](../auth/testing.md). A frozen or moved clock for a test is on [Clock and testing](../datetime/clock-and-testing.md).

---

## Related

- [The application layer — Testing a handler](../core-concepts/application-layer.md#testing-a-handler) — an in-memory repository, and a handler tested with nothing booted.
- [Events — Testing](../events/testing.md) — listeners, aggregates' events, and a whole flow through a booted app.
- [Jobs and queues — Testing](../queue/testing.md) — keeping a job thin, and asserting that a job was queued without `Queue.fake()`.
- [Testing mail](../mail/testing.md) — `preview()` and the `log` mailer.
- [Clock and testing](../datetime/clock-and-testing.md) — freezing and moving time in a test.
- [Where state lives](../database/orm/where-state-lives.md) — request scopes, and `container.runInScope()` for work outside a request.
- [Application boot](../system/application-boot.md) — what `boot()` and `shutdown()` do.
