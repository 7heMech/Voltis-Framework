# Voltis testing

This is guidance for an AI agent building an application with Voltis, shipped with the framework in `node_modules/voltis/agents/rules/`. It is not a rule for working on the framework itself.

Read it before writing a test, and before reaching for any testing helper.

## What there is today

Voltis does not yet give an app testing tools of its own. There is no harness that boots the app for a test, no fakes that record what code queued, dispatched or sent (`Queue.fake()`, `Events.fake()`, `Mail.fake()`), no factories for test data, and no helper that signs a user in or gives a test request a session. They are planned for a later release. **Do not write a call to any of them,** or to any helper the docs do not describe: tell the user it is not built yet, and test in the ways below.

An app tests itself with Bun's own test runner. `bun test` runs every `*.test.ts` file. A test imports `test`, `expect`, `describe`, `beforeAll` and the rest from `bun:test`, and the app's aliases (`@modules/*`, `@shared/*`, `@bootstrap/*`) and the `voltis/*` paths work as they do in the app.

## Where tests go

- **In the module they test,** in its `tests/` folder: `modules/Orders/tests/PlaceOrderHandler.test.ts`. The framework's scans leave out every `tests/` folder and every `*.test.ts` and `*.spec.ts` file, so a test is never taken for one of the app's classes and never reaches a build.
- **An in-memory implementation of a contract** is a class of the module's, named with the `InMemory` prefix (`InMemoryOrderRepository`, `InMemoryOrderSummaryReadModel`) and kept in `Infrastructure/Persistence/`. It implements the contract over a `Map`, and records what was staged for a test to read.
- **A fake that one test file needs can be a class in that file,** but never a class the framework must find: a job or a mail class declared in a test file is refused when code queues or sends it.

## Testing with nothing booted

- **Domain classes** have no IO. Build them through their factories, and assert on what they hold, what they throw, and the events they recorded (`pullDomainEvents()`).
- **A handler or an application service** takes in-memory implementations of its contracts. With nothing booted there is no request, listener or queue: `this.commit()`, `this.discard()` and `this.clear()` do nothing, `this.dispatch()` reaches no listener and `this.queue()` queues nothing, so assert on what it staged. Its entities need ids from `Identity.uuid()` or `Identity.of()`, since nothing fills a pending id.
- **A listener** takes its event as an argument: build the event with its constructor, the listener with fakes of its contracts, and call `handle()`.
- **A job** cannot be tested by building it with `new`: the framework sets `this.payload` and `this.context` only when it runs an attempt. Keep the job thin, and test the service it calls.

```ts
// modules/Orders/tests/PlaceOrderHandler.test.ts
import { expect, test } from 'bun:test';
import { PlaceOrderAction } from '@modules/Orders/Application/Actions/PlaceOrder/PlaceOrderAction';
import { PlaceOrderHandler } from '@modules/Orders/Application/Actions/PlaceOrder/PlaceOrderHandler';
import { InMemoryOrderRepository } from '@modules/Orders/Infrastructure/Persistence/InMemoryOrderRepository';

test('placing an order stages it and hands back its id', async () =>
{
    const orders = new InMemoryOrderRepository();
    const orderId = await new PlaceOrderHandler(orders).handle(new PlaceOrderAction(7, [{ sku: 'MUG-RED', quantity: 2 }]));

    expect(orders.staged.map((order) => order.getId())).toEqual([orderId]);
});
```

## Testing through the booted app

Test with nothing booted wherever you can, and boot the app only for what a plain test cannot reach: which listeners hear an event, what a commit writes, a handler that calls `this.afterCommit()` or `this.transactional()`, code that calls a facade such as `Queue` or `Mail` (every facade throws `GlobalServiceNotBoundError` before boot), and anything that reads config. Boot it with the app's own `createApplication()`, so its kernels decide failures as they do in production:

```ts
// modules/Orders/tests/PlaceOrderFlow.test.ts
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { createApplication } from '@bootstrap/App';
import { PlaceOrderAction } from '@modules/Orders/Application/Actions/PlaceOrder/PlaceOrderAction';
import { PlaceOrderHandler } from '@modules/Orders/Application/Actions/PlaceOrder/PlaceOrderHandler';
import type { OrderRepositoryInterface } from '@modules/Orders/Application/Contracts/OrderRepositoryInterface';

const app = createApplication(process.cwd());   // the app's folder, where bun test runs

beforeAll(async () =>
{
    await app.boot();
});

afterAll(async () =>
{
    await app.shutdown();
});

test('a placed order is written with its lines', async () =>
{
    const orderId = await app.container.runInScope(async (store) =>
    {
        const handler = await app.container.resolve(PlaceOrderHandler, store);
        return await handler.handle(new PlaceOrderAction(7, [{ sku: 'MUG-RED', quantity: 2 }]));
    });

    const lineCount = await app.container.runInScope(async (store) =>
    {
        const orders = await app.container.resolve<OrderRepositoryInterface>('OrderRepositoryInterface', store);
        return (await orders.findOrFail(orderId)).getLines().length;   // a value, never the order itself
    });

    expect(lineCount).toBe(1);
});
```

- **Work a test runs itself is outside any request,** where a commit writes nothing. Run it in `app.container.runInScope()`, resolve through the store it is given, and return values: an object read inside a scope is refused once the scope has ended.
- **A booted app reads `.env`,** so it reaches the database and mailer named there. `bun test` reads a `.env.test` over `.env`: name a database of the tests' own there, and set `MAIL_MAILER=log`.
- **On the `sync` queue connection,** a new app's default, a queued job runs inside the call that queued it, so assert on what the job did. `Mail.to('ada@example.com').preview(WelcomeMail, props)` builds a mail as sending it would, and sends nothing.

## Mistakes to avoid

- A call to `Queue.fake()`, `Events.fake()`, `Mail.fake()`, a factory or a sign-in helper: none of them exists yet.
- A booted test without a `.env.test`, which then writes to the development database or sends through a real mailer.
- Freezing the app's clock to test when an auth link or code expires: auth reads the database's clock.

## Read next

- `../../docs/testing/index.md`: what an app can test today, and what is planned.
- `../../docs/core-concepts/application-layer.md`: *Testing a handler*, with an in-memory repository in full.
- `../../docs/events/testing.md`: aggregates' events, listeners, and a flow through the booted app.
- `../../docs/queue/testing.md`: keeping a job thin, and jobs on the `sync` connection.
- `../../docs/mail/testing.md`: `preview()` and the `log` mailer.
- `../../docs/auth/testing.md`: listeners of auth events, and signing in over a real socket.
