# Streams and signed-in users

A request is checked when it is made: the web group's middleware loads the signed-in user, and a session that is no longer good answers as a visitor who is not signed in. A [streamed response](../core-concepts/http/streaming.md) or an [event stream](../core-concepts/http/server-sent-events.md) is one request that stays open, sometimes for hours, and makes no further request to be checked by. So auth keeps track of every stream a signed-in user opens, and holds it to what a request is held to: when its session ends, the stream ends.

---

## A stream of a signed-in user's own

```typescript
// modules/Users/Interface/Controllers/ActivityController.ts
import { Context, Controller, HttpResponse, bindController } from 'voltis/http';

export class ActivityControllerDefinition extends Controller
{
    public async stream(context: Context): Promise<HttpResponse>
    {
        const user = context.auth.userOrFail();

        return context.response.eventStream(async (stream) =>
        {
            await stream.send({ userId: user.id }, { event: 'connected' });

            while (stream.signal.aborted === false)
            {
                await Bun.sleep(15_000);

                if (stream.signal.aborted === false)
                {
                    await stream.send({ userId: user.id }, { event: 'pulse' });
                }
            }
        });
    }
}

export const ActivityController = bindController(ActivityControllerDefinition);
```

Its route is in the web and auth groups, as any route for a signed-in user is. Nothing else is needed: a stream answered to a request with a signed-in user is tracked as its response starts. A visitor's stream, with nobody signed in, is not tracked.

---

## When a stream ends

A stream is ended when its session would no longer let a request through:

- **its user signs out,** in another request, or in the request that answered with the stream;
- **its user is signed out everywhere,** by a password reset, a password change or a change of address elsewhere;
- **its user is deleted or retired;**
- **its session is revoked;**
- **while signed in as another user,** when that ends: stopped, at its time limit, when the rule no longer says yes, or when the other user is gone.

What happens in the same server process ends the stream at once. What happens in another process, such as a sign-out handled by another server behind the same load balancer, is found by a recheck every `auth.streams.recheckInterval`, thirty seconds by default, which holds each open stream to its user's row, their sessions-invalidated stamp, and the rule for signing in as another user. A stream on another server therefore stays open for up to that long after its session ends.

A password change made by the stream's own session keeps that session's streams open: the change signs out the user's other sessions, not this one.

### What the stream sees

- **An event stream is closed cleanly,** after a `: session ended` comment line. The browser's `EventSource` reconnects by itself, and its new request, with no session behind it now, is answered with a `401`.
- **Any other streamed response is cut off,** so its client sees the transfer fail rather than end as though it were complete.
- **The request's signal aborts,** so a producer waiting on `stream.signal`, or passing it to `fetch()`, stops its work.
- **The request's scope ends as failed,** with the reason `session-ended`, so work hooked to the end of the request sees how it ended.

### A stream does not keep its session alive

An open stream makes no request, so it does not renew its session's idle time ([Storage and saving](../session/storage-and-saving.md)). A user whose only activity is an open stream is signed out when the session's idle timeout passes, and the next recheck ends the stream with it.

---

## Changing the session from a stream

The session is saved once, as the response starts. A stream's producer runs after that, so a call that would change the session is refused there, before it writes anything, with `SessionClosedError`: signing in or out, changing a password or an address, and starting or stopping signing in as another user. Make such a change in the controller, before returning the stream.

Reads go on working in the producer: `context.user` and `context.auth` answer from the request as it stood when the stream began.

---

## Turning the recheck off

`auth.streams.recheckInterval: null` turns the recheck off. Streams are still ended at once for what happens in their own process, but nothing finds what another process did: a stream is no longer held to its user's row, their stamp, or the rule for signing in as another user, and stays open until its client disconnects or the server stops, though its client can make no new request. In production, the server warns about it as it starts.

A recheck that cannot read the database is logged as a warning. After three failed rechecks in a row, every tracked stream is ended, since none of them can be vouched for.

**Keep the recheck on.** Each pass is one indexed read of the open streams' sessions and one of their users, whatever the number of streams, and it is the only check that holds a stream to everything a request is held to.

---

## Checks of your own

A producer can check things of its own as it runs, on top of the recheck: something only your app knows, such as an account it suspended or a subscription that lapsed, or the user's session itself, more often than the recheck's interval. It reads what it needs in the controller, before returning the stream, since the session closes as the response starts, and checks it with calls any code can make:

```typescript
// modules/Users/Interface/Controllers/ActivityController.ts
import { Auth } from 'voltis/auth';
import type { AuthUserId } from 'voltis/auth';
import { Context, Controller, HttpResponse, bindController } from 'voltis/http';
import { SessionManager } from 'voltis/session';

export class ActivityControllerDefinition extends Controller
{
    public constructor(private readonly sessions: SessionManager)
    {
        super();
    }

    public async stream(context: Context): Promise<HttpResponse>
    {
        // Read now: the session closes as the response starts.
        const userId = context.auth.userOrFail().id;
        const sessionId = context.session.id;

        return context.response.eventStream(async (stream) =>
        {
            while (stream.signal.aborted === false)
            {
                await Bun.sleep(15_000);

                if (await this.isStillSignedIn(userId, sessionId) === false)
                {
                    await stream.send({ reason: 'signed-out' }, { event: 'ended' });

                    return;
                }

                await stream.send({ userId: userId }, { event: 'pulse' });
            }
        });
    }

    private async isStillSignedIn(userId: AuthUserId, sessionId: string | null): Promise<boolean>
    {
        if (sessionId === null || await Auth.findUser(userId) === null)
        {
            return false;
        }

        const liveSessions = await this.sessions.listForUser(userId);

        return liveSessions.some((liveSession) => liveSession.id === sessionId);
    }
}

export const ActivityController = bindController(ActivityControllerDefinition);
```

- **`SessionManager.listForUser(userId)`** lists the user's sessions that have not expired. When the stream's session is not among them, it was signed out, revoked or has expired ([Managing sessions](../session/managing-sessions.md)).
- **`Auth.findUser(userId)`** answers `null` once the user is deleted or retired.
- **Returning from the producer ends the stream.** An event stream then closes, and the browser's `EventSource` reconnects by itself, so tell the page to stop first, as the `ended` event above does, and have the page close its `EventSource` when it hears it. For a session that has gone, the reconnect is answered with a `401` anyway; for a condition of your own, the route must refuse it too, or the page reconnects to a stream that ends again.

What a check of your own cannot do, and why it goes beside the recheck rather than in its place:

- **It cannot see the sessions-invalidated stamp,** which no `AuthUser` and no session hands to app code. A password change in another process that signed the user out everywhere, but failed to delete this session's row, leaves the session listed; the recheck ends the stream, since it compares the stamp.
- **It does not ask the rule for signing in as another user again,** or watch that time limit, unless your code does it too.
- **It ends the stream your own way,** without the framework's `: session ended` comment, without aborting the request's signal, and without the request's scope ending as `session-ended`.

---

## Related

- [Server-sent events](../core-concepts/http/server-sent-events.md) — event streams in general.
- [Streaming](../core-concepts/http/streaming.md) — streamed responses, and how a stream ends.
- [Signing in and out](./signing-in-and-out.md) — what signs a session out.
- [Configuration](./configuration.md) — `auth.streams.recheckInterval`.
- [Security](./security.md) — the risk a stream on another server carries for up to one recheck.
