# The browser client

`voltis/client` is how a page's code calls the app's own server: JSON out, JSON back, with the session's cookie and its CSRF token sent along. It calls any route of the app's own server, `/data/…`, `/action/…` or `/api/…` alike, and no other server.

```typescript
// shared/resources/client.ts, abridged
import { VoltisClient } from 'voltis/client';

export const client = new VoltisClient({
    csrfTokenPath: '/data/csrf-token',
});
```

```typescript
// in a page's <script setup lang="ts">
import { client } from '@shared/resources/client';
import type { CalendarEventListJson } from '@modules/Calendar/Interface/Resources/CalendarEventJson';

const { data: eventList } = await client.get<CalendarEventListJson>('/data/calendar/events');
```

It refuses another server because every request it sends carries the session's cookie and, on every method but `GET`, the CSRF token. Neither may reach another site. To call another service, use `fetch()`, which sends neither.

A new app's client, in `shared/resources/client.ts`, is written out under [The client in a new app](#the-client-in-a-new-app): one client for every page, which deals with a lost sign-in in one place.

---

## The methods

| Method | Sends | Hands back |
| --- | --- | --- |
| `get<DataType>(path, options?)` | Nothing | `{ ok: true, status, data }` |
| `delete<DataType>(path, options?)` | Nothing | `{ ok: true, status, data }` |
| `post<DataType, InputType>(path, input?, options?)` | `input` as JSON | `{ ok: true, status, data }`, or a failed validation |
| `put<DataType, InputType>(path, input?, options?)` | `input` as JSON | the same |
| `patch<DataType, InputType>(path, input?, options?)` | `input` as JSON | the same |

- **`data`** is the answer's body, parsed, as the type the call names. The type is your statement about the route, and is not checked: keep it in a plain type file beside the server's resource, as [Data and forms](./data-and-forms.md) shows. An answer with no body, a `204` say, has `undefined` as its data.
- **`status`** is the answer's status, from 200 to 299.
- **`path`** is a path of this app, such as `/data/events?page=2`. Build a query string with `URLSearchParams` when it holds a value.

### A failed validation

`post()`, `put()` and `patch()` hand a `422` back, not thrown, since a form that needs correcting is an outcome to show:

```typescript
const response = await client.post<CreatedEventJson, CreateEventInput>('/action/calendar/events', input);

if (response.ok)
{
    notice.value = `Event ${response.data.id} was created.`;
}
else
{
    fieldErrors.value = response.error.fields;   // { title?: string[], ... }
}
```

The failure is `{ ok: false, status: 422, error }`, where `error` is a `ValidationFailedError`:

- **`error.fields`** holds each field's messages, by the path the server reported them at, typed by the call's `InputType`: `fields.title`, and a nested field by its path, `fields['attendees.0.email']`. A path the input does not have is a compile error.
- **`error.message`** is the server's message, without the `422 ` the server's JSON starts it with, so a page can show it as it is.

The client reads the shape the framework's validation failure has: a `422` whose body has an `errors` object of message lists. Any other `422` is a plain failure, thrown as below.

#### The paths `fields` is typed by

The keys of `fields` are the paths the server's validation reports messages at, read from the input type:

| Input type | Paths |
| --- | --- |
| `{ title: string }` | `title` |
| `{ address: { postcode: string } }` | `address`, `address.postcode` |
| `{ tags: string[] }` | `tags`, and each tag by its index: `tags.0`, `tags.1`, … |
| `{ attendees: { email: string }[] }` | `attendees`, `attendees.0`, `attendees.0.email`, … |
| any input | `''`, where a check of the whole input (`.refine(...)`) reports |

- **Name the input type as the call's second type argument,** as `post<CreatedEventJson, CreateEventInput>(...)` does. It is never inferred from the object a call sends, since the server also reports the fields that object left out, such as a required field the form never filled in. A call that names no input type reads any path.
- **An optional or nullable object or list** is followed as if present: its fields' paths are there for when it was sent.
- **Where the input type does not say what a field holds,** any path below that field is allowed: below a field typed `unknown`, below an object with an index signature (`Record<string, boolean>`), and below ten levels of nesting, where each list and each object counts as one, so a type that refers to itself, such as a tree of categories, still compiles.
- **A field that holds a function is left out,** since JSON does not carry one.

`FieldErrorPath<InputType>` is that set of paths, for code that takes a path as a value:

```typescript
import type { FieldErrorPath, FieldErrors } from 'voltis/client';
import type { CreateEventInput } from '@modules/Calendar/Interface/Requests/CreateEventInput';

function firstMessage(fields: FieldErrors<CreateEventInput>, path: FieldErrorPath<CreateEventInput>): string | null
{
    return fields[path]?.[0] ?? null;
}
```

The paths agree with the ones the server's own `SchemaErrorPath` gives a request's schema, as long as the input type describes what the request validates, which [`InputMatchesRequest`](./data-and-forms.md#checking-the-input-type-against-the-request) checks.

### What is thrown

| Thrown | Code | When |
| --- | --- | --- |
| `ValidationFailedError` | `client-validation-failed` | A `get()` or `delete()` answered `422` in the validation shape, as a query the server refused is. They send no input, so they hand back no failure |
| `UnauthenticatedError` | `client-unauthenticated` | The server answered `401`: nobody is signed in. Thrown after `onUnauthenticated` has run |
| `EmailUnverifiedError` | `client-email-unverified` | The server answered `403` with the code `email_unverified`: the route needs a verified email address. Thrown after `onEmailUnverified` has run |
| `CsrfTokenUnavailableError` | `client-csrf-token-unavailable` | The request needed a token, and the route `csrfTokenPath` names answered outside `2xx`. The request was not sent |
| `RequestFailedError` | `client-request-failed` | Any other answer outside `2xx`, from every method, and a `2xx` answer whose body is not JSON. It holds `status` and `body` (the parsed JSON, the text, or `null`) |
| `RequestTimedOutError` | `client-request-timed-out` | The server did not answer within the call's time limit. It holds `method`, `path` and `timeoutMs` |
| `RedirectedRequestError` | `client-request-redirected` | The server answered with a redirect, which the client never follows |
| `CrossOriginRequestError` | `client-cross-origin-request` | The address is on another origin. Nothing is sent |
| `fetch()`'s own error | | The request could not be sent, or its `signal` was aborted. It is passed on unchanged |

Every error the client makes extends `ClientError` and has a stable `code`, so `error instanceof ClientError` tells them apart from anything else a page throws. `UnauthenticatedError`, `EmailUnverifiedError` and `CsrfTokenUnavailableError` are each a `RequestFailedError` too, with its `status` and `body`.

```typescript
import { RequestFailedError } from 'voltis/client';

try
{
    const { data } = await client.get<CalendarEventJson>(`/data/calendar/events/${encodeURIComponent(id)}`);
    event.value = data;
}
catch (loadError)
{
    problem.value = loadError instanceof RequestFailedError && loadError.status === 404
        ? 'That event no longer exists.'
        : 'The event could not be loaded.';
}
```

---

## What every request carries

- **`Accept: application/json`,** so the server answers with JSON and never with a page or a redirect back to a form.
- **The session's cookie,** since the request goes to the page's own origin.
- **The CSRF token,** on every method but `GET`, sent as `X-CSRF-Token`. A `GET` never sends one.
- **`Content-Type: application/json`,** with a body, on `post()`, `put()` and `patch()`.

### The CSRF token

The client keeps the session's token with no code of yours ([CSRF protection](../session/csrf.md)):

- **It sends the token the last answer carried** in its own `X-CSRF-Token` header, or, before any answer has carried one, the one in the page's `csrf-token` meta tag, which a view writes with [`csrfMetaTag()`](../views/forms.md#the-csrf-token). It writes each token an answer carries into the meta tag, adding the tag to a page that has none, so a page's own `fetch()` code that reads the tag has it too.
- **With `csrfTokenPath`, it asks for a token before it needs one.** A page whose shell holds no token, as a page outside the web group does, has none until an answer brings one, so its first `POST` would be refused. A client given `csrfTokenPath` asks that route for the token first, whenever it holds none: a `GET` route of your app's own, in the web group, that makes the session's token and answers with no content, such as a new app's `/data/csrf-token`. When that route answers outside `2xx`, the request is not sent, and the call throws `CsrfTokenUnavailableError`.
- **A request refused for a missing or out-of-date token is sent once more,** with the token the refusal carried, a `403` whose code is `csrf_token_mismatch`. The server refuses such a request before any of your code runs, so nothing is done twice, and a request is never sent a third time.
- **`client.forgetCsrfToken()` drops the token it holds.** A token belongs to one session, so call it once your app has ended the session, as after a sign-out: the next request that needs a token asks `csrfTokenPath` for the new one.

---

## A lost sign-in, and an address that is not verified

Two answers are dealt with in one place, through options of the client's, for every page:

- **`onUnauthenticated`** runs when the server answers any call with a `401`: nobody is signed in, most often because the session ended while the page was open. Send the page to the sign-in page from here.
- **`onEmailUnverified`** runs when the server answers any call with a `403` whose code is `email_unverified`: the route needs a verified email address, and the signed-in user's is not. Send the page to the page where the address is verified.

Each may return a promise, which is awaited. The call that was refused then throws, `UnauthenticatedError` or `EmailUnverifiedError`, so the code that made it stops there. The `403` still reaches the browser, and shows in its console, since the client cannot hide what the server answered.

Code that calls your app without the client, such as a page's own `fetch()`, reads the status and the code from the answer itself.

---

## How long a call waits

A call waits thirty seconds for the server, then rejects with `RequestTimedOutError`.

- **`timeoutMs`** on the client changes the limit for every call, and a call's own `timeoutMs` takes its place for that call. `null` waits with no limit, for a call that is meant to take long.
- **The limit covers the whole call,** from the call until its answer has been read, the request for a token and a second send after a refusal for the token included.
- **A change whose call timed out may still have been made.** The server may have done the work and been slow to answer, so a page reads the data again rather than assuming nothing happened.
- **The server's own limit comes after the client's.** The server closes a request whose answer has not started after about 35 seconds, so a call left at thirty seconds gives up first ([The HTTP server](../servers/http.md)). Longer work belongs in a stream or a queued job.

```typescript
const { data } = await client.post<ReportJson, ReportInput>('/action/reports', input, { timeoutMs: 120_000 });
```

---

## Cancelling a call

Every method takes a `signal` in its options, its last argument, to cancel a call the page no longer wants:

```typescript
const controller = new AbortController();

onUnmounted(() => controller.abort());

const { data } = await client.get<SearchResultsJson>(`/data/search?${new URLSearchParams({ term })}`, { signal: controller.signal });
```

An aborted call rejects with the signal's reason, `fetch()`'s own error. A call that should give up sooner than the client's limit passes its own `timeoutMs`, and rejects with `RequestTimedOutError`.

---

## A page of rows

`voltis/client` exports the types of a paginated answer as the server sends it, under the names `voltis/pagination` gives them on the server: `PageEnvelope`, `OffsetPageEnvelope`, their linked forms `LinkedPageEnvelope` and `LinkedOffsetPageEnvelope`, and their `meta` and `links`. The browser cannot import `voltis/pagination`, so these are its copies, held to the server's by the framework's own tests.

```typescript
import type { LinkedPageEnvelope } from 'voltis/client';

const { data: page } = await client.get<LinkedPageEnvelope<CalendarEventJson>>('/data/calendar/events');

events.value = page.data;
nextLink.value = page.links.next;
```

The envelope's fields are on [The JSON envelope](../pagination/json-envelope.md).

---

## Why it refuses another server

The client calls the origin the page was loaded from, and nothing else:

- **An address on another origin is refused before anything is sent**, with `CrossOriginRequestError`. That covers another host, another scheme or port, a protocol-relative `//host/…`, a backslash written for a slash, `user@host`, an address with a tab or a line break inside it, and `javascript:`, `data:` and `blob:` addresses.
- **A redirect is never followed**, with `RedirectedRequestError`, since a redirect could lead the token to another address. A path that ends in `/` is redirected by the router to the path without it, so call the path without the slash.

A front end on another site, and an API server on another origin the app names, are not supported yet: see [Not here yet](./not-here-yet.md).

---

## Streams

The client has no streams yet. A page reads an event stream with the browser's own `EventSource`, which sends the session's cookie, reconnects by itself, and is not held to the client's time limit ([Server-sent events](../core-concepts/http/server-sent-events.md)).

---

## The client in a new app

A new app's `shared/resources/client.ts` makes the one client every page uses:

```typescript
// shared/resources/client.ts
import { VoltisClient } from 'voltis/client';
import { usersPages } from '@modules/Users/Interface/Routes/users.pages';
import { auth } from '@shared/resources/auth';
import { router } from '@shared/resources/router';

async function moveKeepingNext(pagePath: string): Promise<void>
{
    const currentRoute = router.currentRoute.value;

    if (currentRoute.path === pagePath)
    {
        return;
    }

    await router.push({ path: pagePath, query: { next: currentRoute.fullPath } });
}

export const client = new VoltisClient({
    csrfTokenPath: '/data/csrf-token',
    timeoutMs: 30_000,

    onUnauthenticated: async function (): Promise<void>
    {
        client.forgetCsrfToken();
        auth.forgetUser();

        await moveKeepingNext(usersPages.signIn);
    },

    onEmailUnverified: async function (): Promise<void>
    {
        await moveKeepingNext(usersPages.verifyEmail);
    },
});
```

The page the person was on travels as `next`, so they come back to it once they have signed in or verified their address ([The starter kit](../auth/starter-kit.md)).

---

## Testing

`new VoltisClient({ fetch, page })` takes a `fetch` to send requests with and a `page` to read the address and the meta tag from, in place of the browser's own. Both are for code that runs the client where there is no browser, such as a test. A `page` is a `ClientPage`, the few members of the browser's `window` the client uses: `location.origin`, and the document's `querySelector()`, `createElement()` and `head`, whose elements are `ClientPageElement`s with `getAttribute()` and `setAttribute()`. A browser's `window` fits it.

A page's own code passes neither: a `fetch` of your own is called with the cookie and the token, and the client can no longer vouch for where they go.

---

## Related

- [Data and forms](./data-and-forms.md) — reading and changing data from a Vue page, with plain type files beside a resource and a request.
- [What browser code may import](./browser-and-server-code.md) — why `voltis/client` is the one framework import browser code makes.
- [Views — Forms](../views/forms.md#the-csrf-token) — `csrfMetaTag()`, the tag the client reads its token from.
- [Exception handling](../core-concepts/exception-handling.md#validationexception--errors-payload) — the `422` body the client reads, and what a handler of your own must keep.
- [The JSON envelope](../pagination/json-envelope.md) — the fields of a page of rows.
- [CSRF protection](../session/csrf.md) — the check the token the client sends passes, and `/data/csrf-token`.
- [The starter kit](../auth/starter-kit.md) — the client in a new app, and the pages it sends a person to.
