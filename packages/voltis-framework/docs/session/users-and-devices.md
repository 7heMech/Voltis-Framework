# Users and devices

A stored session has an identity of its own: an id, the user it belongs to, when it started and when it ends, and the device it is used from. This page covers reading those, a "your devices" page built on them, and the user-binding primitives the [Auth module](../auth/index.md) builds on.

---

## A session's identity

| Member | What it is |
|---|---|
| `session.id` | The stored session's own id, a uuid that stays the same when the session's ID rotates |
| `session.userId` | The user attached to the session, or `null` when it has none |
| `session.createdAt` | When the session was first stored |
| `session.lastActivityAt` | When the session's activity was last written |
| `session.expiresAt` | The session's absolute deadline |
| `session.device` | What this request's user agent says about its device |

All but `device` are `null` until the session is stored, which is its [first write](./using-the-session.md#a-session-is-stored-by-its-first-write). The instants are `Instant`s from `voltis/datetime`.

**`session.id` is never the ID in the visitor's cookie.** The cookie holds a secret; `session.id` is a plain identifier, safe to put in a page, a log line or an event, and it is what a list of a user's devices marks as "this one".

`lastActivityAt` is written at most once per `session.activityRenewalInterval` (a minute by default), so it can trail the last request by that long. See [The activity write](./storage-and-saving.md#the-activity-write).

---

## A new ID: `regenerate()`

`session.regenerate()` gives the session a new ID and keeps its values. The ID the visitor held stops working once the request's session is saved, and the response carries the new one.

```typescript
// Illustrative — in a controller action on a route with a session
context.session.regenerate();
```

Use it when the visitor's privilege changes in a way of your own, such as confirming their password before a sensitive page. A session that is not stored yet gets a fresh ID when it is, so `regenerate()` changes nothing for one.

The session also changes its ID by itself whenever its user changes: see [User binding](#user-binding).

---

## Devices

`session.device` reads the request's `User-Agent` header the first time it is asked for, and answers a `SessionDevice`, or `null` when the header says nothing usable:

| Field | Such as |
|---|---|
| `type` | A `SessionDeviceType`: `desktop`, `mobile`, `tablet`, `tv`, `bot` or `ai-agent` |
| `browserName` | `Chrome`, `Safari` |
| `browserVersion` | `126.0.0.0` |
| `operatingSystemName` | `macOS`, `Android` |
| `operatingSystemVersion` | `14.5` |

Each field is `null` when the user agent does not say. `bot` is a crawler or a monitor, and `ai-agent` a crawler or an agent working for an AI system.

**A device is information for a list, never a security signal.** A user agent is whatever the client says it is, and an agent driving an ordinary browser looks like that browser. Never decide access on it.

A stored session keeps the user agent and IP address of the last request that wrote to it, and each listed session's device is read from that stored user agent:

- **The user agent** is stored only when it is printable ASCII, which is what the header is made of, and is cut to 1,024 characters. One holding anything else is not stored at all, since decoding it by guesswork would store corrupted text.
- **The IP address** is the client address the request reports ([Trusted proxies](../core-concepts/http/trusted-proxies.md)), stored only when it reads as one.

Both come from the client, so render them as untrusted text.

---

## A "your devices" page

A signed-in user can see every browser they are signed in on, and sign any of them out. `SessionManager` lists the user's sessions and revokes one, and `context.session.id` marks the one in use.

A resource shapes each listed session for the response:

```typescript
// modules/Account/Interface/Resources/DeviceResource.ts
import { Resource } from 'voltis/http';
import type { SessionSummary } from 'voltis/session';

export class DeviceResource extends Resource<SessionSummary>
{
    public toJson(summary: SessionSummary)
    {
        return {
            id: summary.id,
            type: summary.device?.type ?? null,
            browser: summary.device?.browserName ?? null,
            operatingSystem: summary.device?.operatingSystemName ?? null,
            ipAddress: summary.ipAddress,
            signedInAt: summary.createdAt,
            lastActiveAt: summary.lastActivityAt,
        };
    }
}
```

The controller injects `SessionManager`:

```typescript
// modules/Account/Interface/Controllers/DevicesController.ts
import { Controller, bindController } from 'voltis/http';
import type { Context, HttpResponse } from 'voltis/http';
import { SessionManager } from 'voltis/session';

import { DeviceResource } from '@modules/Account/Interface/Resources/DeviceResource';

export class DevicesControllerDefinition extends Controller
{
    public constructor(private readonly sessions: SessionManager)
    {
        super();
    }

    public async index(context: Context): Promise<HttpResponse>
    {
        const user = context.auth.userOrFail();

        return context.response.json({
            currentSessionId: context.session.id,
            devices: DeviceResource.collection(await this.sessions.listForUser(user.id)),
        });
    }

    public async revoke(context: Context): Promise<HttpResponse>
    {
        const user = context.auth.userOrFail();
        const revocation = await this.sessions.revokeForUser(user.id, context.request.param('session') ?? '');

        return context.response.json({ outcome: revocation.outcome });
    }

    public async revokeOthers(context: Context): Promise<HttpResponse>
    {
        return context.response.json({ revokedCount: await context.session.revokeOthers() });
    }
}

export const DevicesController = bindController(DevicesControllerDefinition);
```

Its routes sit in the web and auth groups, so a visitor who is not signed in is refused before the controller runs, and with `RefuseWhileImpersonatingMiddleware`, since the page is about the person's own sign-ins ([Protecting routes](../auth/protecting-routes.md)):

```typescript
// modules/Account/Interface/Routes/account.routes.ts, in registerAccountRoutes(router)
router.group({ middleware: [HttpGroup.Web, HttpGroup.Auth, RefuseWhileImpersonatingMiddleware] }, (group) =>
{
    group.get('/data/account/devices', DevicesController.index).name('account.devices.index');
    group.post('/action/account/devices/:session/revoke', DevicesController.revoke).name('account.devices.revoke');
    group.post('/action/account/devices/revoke-others', DevicesController.revokeOthers).name('account.devices.revoke-others');
});
```

- **`listForUser()`** answers the user's sessions that have not expired, the most recently used first. A page marks the current one where `id` equals `currentSessionId`. A session whose user is signed in as another user stays its own user's: it is listed among the impersonator's sessions, never the other user's, and revoking the impersonator's sessions ends it.
- **`revokeForUser(userId, sessionId)`** deletes the session only when it belongs to `userId`. The session id comes straight from the request, and a user can never sign out someone else's device with it: another user's id, an unknown id, or one that is not a uuid all answer `{ outcome: 'not-found' }` and delete nothing.
- **`session.revokeOthers()`** signs out every other device of the session's user and answers how many it deleted.

A revoked session stops working on its next request, even one already running. See [Managing sessions](./managing-sessions.md) for the rest of `SessionManager`.

---

## User binding

Signing users in and out is the [Auth module](../auth/signing-in-and-out.md)'s job: use it rather than building your own sign-in on the session. The methods below are the primitives it uses, and what they guarantee is a property of every session.

| Member | What it does |
|---|---|
| `attachUser(userId)` | Makes `userId` the session's user, gives the session a new ID and a new CSRF token, and starts its absolute deadline again. The session keeps its values, and a guest's session is stored by this even with no values in it |
| `detachUser()` | Removes the session's user and keeps its values, with a new ID and a new CSRF token. A session with no user is left as it is |
| `invalidate()` | Discards the session: its values are removed now, and its stored row is deleted when the request's session is saved, by the row's id, so even after another request gave the session a new ID meanwhile. Anything written afterwards in the same request starts a new session with no user |
| `revokeOthers()` | Deletes every other session of the session's user, now, and answers how many it deleted |

What these keep true:

- **The ID changes whenever the user does.** An ID someone learned before a user was attached to it, or after one was removed, names no session from then on.
- **Attaching a user keeps the session's values,** including when it had another user before (`previousUserId` on the event). Discarding them first is `invalidate()`.
- **`revokeOthers()` uses the user the session has now,** one attached earlier in the same request included. It throws `SessionUserNotAttachedError` when the session has none, and `SessionInTransactionError` inside a database transaction.
- **`detachUser()` is not signing out.** Signing out discards the session with `invalidate()`; `detachUser()` is for an app that means to keep the visitor's data without the user.

Each change is announced by an event once it is stored: see [Session events](./events.md). `SessionInvalidatedEvent` is dispatched only when a row was deleted, so not when another request had already deleted it.

### User ids

`session.userIdType` in `config/session.ts` says what a user id is, and fixes the type of the table's `user_id` column when it is installed:

- **`bigint`** (the default): an integer no larger than `Number.MAX_SAFE_INTEGER`.
- **`uuid`:** a uuid string, in either case.

A user id that does not fit is refused where it is given, with a `SessionUserIdError`, never at the save. The column carries no foreign key, since the session does not know your users table.

---

## Related

- [Managing sessions](./managing-sessions.md) — every method of `SessionManager`, and revoking outside a request.
- [Session events](./events.md) — the events attaching, detaching and revoking dispatch.
- [Signing in and out](../auth/signing-in-and-out.md) — the Auth module's sign-in and sign-out, built on these primitives.
- [Security](./security.md#session-fixation) — why the ID changes with the user, and the CSRF token.
- [Resources](../core-concepts/http/resources.md) — shaping each listed session for a response.
- [Storage and saving](./storage-and-saving.md) — when the identity changes above are written.
