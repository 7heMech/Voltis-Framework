# The browser client

`voltis/client` is how a page's code calls the app's own server: JSON out, JSON back, with the session's cookie and its CSRF token sent along. It calls any route of the app's own server, `/data/…`, `/action/…` or `/api/…` alike, and no other server.

```typescript
// shared/resources/client.ts, in a new app
import { VoltisClient } from 'voltis/client';

export const client = new VoltisClient();
```

```typescript
// in a page's <script setup lang="ts">
import { client } from '@shared/resources/client';
import type { CalendarEventListJson } from '@modules/Calendar/Interface/Resources/CalendarEventJson';

const { data: eventList } = await client.get<CalendarEventListJson>('/data/calendar/events');
```

It refuses another server because every request it sends carries the session's cookie and, on every method but `GET`, the CSRF token. Neither may reach another site. To call another service, use `fetch()`, which sends neither.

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

- **`error.fields`** holds each field's messages, by the field's name, typed by the call's `InputType`, so `fields.title` is known to the editor. A nested field is read by its path: `fields['attendees.0.email']`.
- **`error.message`** is the server's message, without the `422 ` the server's JSON starts it with, so a page can show it as it is.

The client reads the shape the framework's validation failure has: a `422` whose body has an `errors` object of message lists. Any other `422` is a plain failure, thrown as below.

### What is thrown

| Thrown | When |
| --- | --- |
| `ValidationFailedError` | A `get()` or `delete()` answered `422` in the validation shape, as a query the server refused is. They send no input, so they hand back no failure |
| `RequestFailedError` | Any other answer outside `2xx`, from every method, and a `2xx` answer whose body is not JSON. It holds `status` and `body` (the parsed JSON, the text, or `null`) |
| `RedirectedRequestError` | The server answered with a redirect, which the client never follows |
| `CrossOriginRequestError` | The address is on another origin. Nothing is sent |
| `fetch()`'s own error | The request could not be sent, or its `signal` was aborted. It is passed on unchanged |

Every error the client makes extends `ClientError` and has a stable `code`, so `error instanceof ClientError` tells them apart from anything else a page throws.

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
- **The CSRF token,** on every method but `GET`, sent as `X-CSRF-Token`. It is the token the last answer carried in its own `X-CSRF-Token` header, or, before any answer has carried one, the one in the page's `csrf-token` meta tag, which a view writes with [`csrfMetaTag()`](../views/forms.md#the-csrf-token). A `GET` never sends one. The client keeps the token current by itself: it writes each one an answer carries into the meta tag, adding the tag to a page that has none, and when the server refuses a request because its token is missing or out of date (a `403` whose code is `csrf_token_mismatch`), it sends the request once more with the token that answer carried. The server refuses such a request before any of the app's code runs, so nothing is done twice.
- **`Content-Type: application/json`,** with a body, on `post()`, `put()` and `patch()`.

---

## Cancelling a call

Every method takes a `signal` as its last argument, to cancel a call the page no longer wants, or to give one a time limit:

```typescript
const controller = new AbortController();

onUnmounted(() => controller.abort());

const { data } = await client.get<SearchResultsJson>(`/data/search?${new URLSearchParams({ term })}`, { signal: controller.signal });
```

```typescript
await client.post<SavedJson, NoteInput>('/action/notes', input, { signal: AbortSignal.timeout(5_000) });
```

An aborted call rejects with the signal's reason, `fetch()`'s own error.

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

## Testing

`new VoltisClient({ fetch, page })` takes a `fetch` to send requests with and a `page` to read the address and the meta tag from, in place of the browser's own. Both are for code that runs the client where there is no browser, such as a test. A page's own code passes neither: a `fetch` of your own is called with the cookie and the token, and the client can no longer vouch for where they go.

---

## Related

- [Data and forms](./data-and-forms.md) — reading and changing data from a Vue page, with plain type files beside a resource and a request.
- [What browser code may import](./browser-and-server-code.md) — why `voltis/client` is the one framework import browser code makes.
- [Views — Forms](../views/forms.md#the-csrf-token) — `csrfMetaTag()`, the tag the client reads its token from.
- [Exception handling](../core-concepts/exception-handling.md#validationexception--errors-payload) — the `422` body the client reads, and what a handler of your own must keep.
- [The JSON envelope](../pagination/json-envelope.md) — the fields of a page of rows.
- [Session security](../session/security.md) — the cookie and the CSRF token the client sends.
