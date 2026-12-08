# Testing

Voltis has no testing helpers for auth yet, such as signing a user in for a test with one call ([Not here yet](./not-here-yet.md)). What an app can test today, and how.

---

## Keep auth at the edge

A controller reads `context.auth`, and hands the code behind it plain values: the user's id, their address. A handler that takes an id needs no signed-in user to test, so most of an app's logic is tested with nothing booted, as [The application layer — Testing a handler](../core-concepts/application-layer.md#testing-a-handler) shows.

A handler that injects `AuthManager`, as one that deletes an account does, is tested through a booted app, below, or by keeping the auth call in the controller and the rest in the handler.

---

## A listener of an auth event

An auth event is a plain object, so a listener is tested by building the event and calling the listener:

```typescript
// modules/Accounts/tests/RecordFailedSignIn.test.ts
import { expect, test } from 'bun:test';
import { SignInFailedEvent, SignInFailureReason } from 'voltis/auth';

import type { FailedSignInsInterface } from '@modules/Accounts/Application/Contracts/FailedSignInsInterface';
import { RecordFailedSignIn } from '@modules/Accounts/Application/Listeners/RecordFailedSignIn';

class RecordedFailedSignIns implements FailedSignInsInterface
{
    public readonly addresses: string[] = [];

    public async record(emailAddress: string): Promise<void>
    {
        this.addresses.push(emailAddress);
    }
}

test('a failed sign-in is counted against the address that was typed, account or not', async () =>
{
    const failedSignIns = new RecordedFailedSignIns();
    const listener = new RecordFailedSignIn(failedSignIns);

    await listener.handle(new SignInFailedEvent('ada@example.com', null, SignInFailureReason.UnknownAddress));

    expect(failedSignIns.addresses).toEqual(['ada@example.com']);
});
```

The listener is the one from [Recipes — Acting on repeated failed sign-ins](./recipes.md#acting-on-repeated-failed-sign-ins). Its dependency, a contract of the app's own, is given a test version through its constructor, as any class's is.

---

## A whole flow, through a booted app

Signing in, signing out and what a session does across requests are tested by serving the app and driving it as a browser does: keeping the session cookie between requests, and sending the CSRF token with each request that changes something. It needs a database with the tables installed.

```typescript
// Illustrative — a test that serves the app over a socket; createApplication is from @bootstrap/App
const application = createApplication(appRoot);

await application.boot();
application.run();

await Auth.createUser({ email: 'ada@example.com', password: 'a password of twelve+', firstName: 'Ada', lastName: 'Lovelace' });

// A GET in the web group starts a session, and answers with its CSRF token.
const tokenAnswer = await fetch(`${ application.serverUrl }/data/csrf-token`);
const guestCookie = tokenAnswer.headers.getSetCookie()[0]!.split(';')[0]!;
const token = tokenAnswer.headers.get('X-CSRF-Token')!;

const signIn = await fetch(`${ application.serverUrl }/action/users/sign-in`, {
    method: 'POST',
    headers: { 'Cookie': guestCookie, 'X-CSRF-Token': token, 'Content-Type': 'application/json', 'Accept': 'application/json' },
    body: JSON.stringify({ email: 'ada@example.com', password: 'a password of twelve+' }),
});

// Signing in gives the session a new ID, in a new cookie.
const signedInCookie = signIn.headers.getSetCookie()[0]!.split(';')[0]!;
const me = await fetch(`${ application.serverUrl }/data/users/me`, { headers: { 'Cookie': signedInCookie, 'Accept': 'application/json' } });

expect((await me.json()).user.email).toBe('ada@example.com');

await application.shutdown();
```

- **The CSRF token comes from a `GET`** in the web group, from its `X-CSRF-Token` header, and goes back in the same header ([CSRF protection](../session/csrf.md)). A request with no `Origin` and no `Sec-Fetch-Site`, as `fetch()` in a test sends, is judged by the token alone.
- **Every sign-in and sign-out replaces the session's cookie,** so a test reads the new `Set-Cookie` after each.
- **A code or a link is in the mail the app sends.** With the `log` mailer, it is in the log; a test that needs it reads the email's text from a mailer of its own ([Testing mail](../mail/testing.md)).

---

## Expiry

Auth judges a link's expiry, a code's, and the gap between two emails by the database's clock, not the app's. So a test of these moves the row's time in the database, such as setting a link's `expires_at` in the past, rather than freezing the app's clock, which those checks do not read.

---

## Related

- [Testing your app](../testing/index.md) — what an app can test today, and the testing tools planned for after the MVP.
- [The application layer](../core-concepts/application-layer.md) — testing a handler with nothing booted.
- [Events — Testing](../events/testing.md) — testing listeners, and flows through a booted app.
- [Session testing](../session/testing.md) — the session across requests.
- [Testing mail](../mail/testing.md) — reading the emails a test sends.
- [Application boot](../system/application-boot.md) — `boot()`, `run()`, `serverUrl` and `shutdown()`.
