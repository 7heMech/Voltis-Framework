# Testing

A helper that gives an application's tests a session without a server, such as a `withSession()` for a test request, is *Coming soon*, with the userland testing helpers. Until then, most code that uses the session tests with nothing booted, by keeping the session at the edge of the application.

---

## Keep the session at the edge

`context.session` belongs to the interface layer: a controller, a middleware or a route closure. A controller reads what it needs from the session and hands plain values on, so the handler or service doing the work never sees a session, and its tests need none:

```typescript
// Illustrative — in a controller action; CartSession is a schema of your own
const coupon = context.session.get(CartSession.coupon) ?? null;

const total = await this.priceBasket.handle(new PriceBasketQuery(basketId, coupon));
```

`PriceBasketHandler` takes a coupon code, or `null`, and is tested like any handler: [The application layer — Testing a handler](../core-concepts/application-layer.md#testing-a-handler).

The same holds the other way: a handler returns what changed, and the controller writes it to the session.

---

## A listener of a session event

A session event is built with its plain constructor, so a listener is tested by building one and calling `handle()`:

```typescript
// Illustrative — RecordSignIn and InMemorySignInHistory are classes of your own
import { expect, test } from 'bun:test';
import { SessionUserAttachedEvent } from 'voltis/session';

import { RecordSignIn } from '@modules/Account/Application/Listeners/RecordSignIn';
import { InMemorySignInHistory } from '@modules/Account/tests/InMemorySignInHistory';

test('a sign-in is recorded with the address it came from', async () => {
    const history = new InMemorySignInHistory();
    const event = new SessionUserAttachedEvent(
        '0190a6e2-7b4c-7d3e-9f10-2a3b4c5d6e7f',   // the session's id
        42,                                        // the user attached
        null,                                      // the user before
        '203.0.113.7',
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
    );

    await new RecordSignIn(history).handle(event);

    expect(history.entries).toEqual([{ userId: 42, ipAddress: '203.0.113.7' }]);
});
```

A listener that queues a job, as [Session events](./events.md#listening) shows, queues nothing with nothing booted: what it queued is out of a unit test's sight, so assert it through a booted app ([Queue testing](../queue/testing.md)).

---

## A whole flow, through a booted app

What the session does across requests, such as storing a value on one and reading it on the next, a sign-in rotating the ID, or a revocation ending a session, is tested by serving the app and driving it as a browser does, keeping the session cookie between requests. It needs a database with the session table installed.

A `POST` with no CSRF token is refused, as it would be from another site, so the test first asks for the token, as a page does. A new app's `GET /data/csrf-token` answers with the session's cookie and the token ([CSRF protection](./csrf.md)):

```typescript
// Illustrative — a test that serves the app over a socket; createApplication is from @bootstrap/App
const application = createApplication(appRoot);

await application.boot();
application.run();

const tokenAnswer = await fetch(`${application.serverUrl}/data/csrf-token`);
const cookie = tokenAnswer.headers.getSetCookie()[0]!.split(';')[0]!;   // 'user_session=…'
const csrfToken = tokenAnswer.headers.get('X-CSRF-Token')!;

await fetch(`${application.serverUrl}/cart/coupon`, {
    method: 'POST',
    headers: { Cookie: cookie, 'X-CSRF-Token': csrfToken },
});

const second = await fetch(`${application.serverUrl}/cart/coupon`, { headers: { Cookie: cookie } });

expect(await second.json()).toEqual({ coupon: 'SPRING' });

await application.shutdown();
```

A test of expiry freezes the clock rather than waiting: with the clock moved past `session.idleTimeout`, the next request reads no session ([Clock and testing](../datetime/clock-and-testing.md)).

---

## Related

- [Testing your app](../testing/index.md) — what an app can test today, and the testing tools planned for after the MVP.
- [Using the session](./using-the-session.md) — what a controller reads and writes.
- [The application layer — Testing a handler](../core-concepts/application-layer.md#testing-a-handler) — testing the code behind a controller with nothing booted.
- [Events — Testing](../events/testing.md) — testing listeners, and flows through a booted app.
- [Clock and testing](../datetime/clock-and-testing.md) — freezing time to test expiry.
- [Application boot](../system/application-boot.md) — `boot()`, `run()`, `serverUrl` and `shutdown()`.
