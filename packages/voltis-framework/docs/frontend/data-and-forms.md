# Data and forms

A Vue page reads its data from the server, and sends changes to it, through the [browser client](./client.md), from JSON routes of the app's own:

```vue
<script setup lang="ts">
import { onMounted, ref } from 'vue';
import type { CalendarEventJson, CalendarEventListJson } from '@modules/Calendar/Interface/Resources/CalendarEventJson';
import { client } from '@shared/resources/client';

const events = ref<readonly CalendarEventJson[]>([]);
const problem = ref<string | null>(null);

onMounted(async () =>
{
    try
    {
        const { data: eventList } = await client.get<CalendarEventListJson>('/data/calendar/events');

        events.value = eventList.data;
    }
    catch (loadError)
    {
        problem.value = 'The events could not be loaded.';
        console.error('The calendar could not read /data/calendar/events.', loadError);
    }
});
</script>
```

---

## `/data` and `/action`

What a page reads lives under `/data`, and what it changes under `/action`:

```typescript
// modules/Calendar/Interface/Routes/calendar.routes.ts, in the web group
group.get('/data/calendar/events', CalendarController.index).name('calendar.events');
group.get('/data/calendar/events/:id', CalendarController.event).name('calendar.events.show');
group.post('/action/calendar/events', CalendarController.store).name('calendar.events.store');
group.delete('/action/calendar/events/:id', CalendarController.destroy).name('calendar.events.destroy');
```

They are kept apart from the pages' own addresses, so no address has to answer both a page and JSON: `/calendar` is a page, answered with the shell, and `/data/calendar/events` is its data. The routes are ordinary JSON routes, answered with a [resource](../core-concepts/http/resources.md) and validated with a [form request](../validation/form-requests.md), and they sit in the web group, so they have the session the client's cookie and CSRF token belong to.

---

## Types both sides share

A page cannot import a server class: the class imports the framework, which the browser's build refuses. So the shape of what a route sends, and of what a page sends to it, is a plain type, in a file beside the server class it describes, which imports nothing:

| File | Beside | Holds | The server | The page |
| --- | --- | --- | --- | --- |
| `<Name>Json.ts` | a resource, in `Interface/Resources/` | What a route answers with | the resource's `toJson()` returns it | `client.get<CalendarEventJson>(…)` |
| `<Name>Input.ts` | a request, in `Interface/Requests/` | What a page sends | checked against the request ([below](#checking-the-input-type-against-the-request)) | `client.post<…, CreateEventInput>(…)` |

```typescript
// modules/Calendar/Interface/Resources/CalendarEventJson.ts — read by the server and the browser
export type CalendarEventJson = {
    readonly id: string;
    readonly title: string;
    readonly date: string;
};
```

```typescript
// modules/Calendar/Interface/Resources/CalendarEventResource.ts — the server
export class CalendarEventResource extends Resource<CalendarEventDTO>
{
    public toJson(event: CalendarEventDTO): CalendarEventJson
    {
        return { id: event.id, title: event.title, date: event.date };
    }
}
```

The resource returns the type the page reads, so the compiler holds the two together: a field the resource stops sending is a compile error on the server. Each such file is browser code once a page imports it, so it imports nothing from `voltis/*` ([What browser code may import](./browser-and-server-code.md)).

---

## A form

A Vue form posts with `post()`, `put()` or `patch()`, and a failed validation comes back as an outcome, not an error, with each field's messages:

```vue
<script setup lang="ts">
import { reactive, ref } from 'vue';
import type { FieldErrors } from 'voltis/client';
import type { CreateEventInput } from '@modules/Calendar/Interface/Requests/CreateEventInput';
import type { CreatedCalendarEventJson } from '@modules/Calendar/Interface/Resources/CalendarEventJson';
import { client } from '@shared/resources/client';

const form = reactive({ title: '', startsAt: '', endsAt: '' });
const fieldErrors = ref<FieldErrors<CreateEventInput>>({});
const notice = ref<string | null>(null);

async function createEvent(): Promise<void>
{
    fieldErrors.value = {};

    const input: CreateEventInput = { title: form.title, startsAt: form.startsAt, endsAt: form.endsAt };
    const response = await client.post<CreatedCalendarEventJson, CreateEventInput>('/action/calendar/events', input);

    if (response.ok)
    {
        notice.value = `Event ${response.data.id} was created.`;
    }
    else
    {
        fieldErrors.value = response.error.fields;
    }
}
</script>

<template>
    <form @submit.prevent="createEvent">
        <label>
            Title
            <input v-model="form.title" type="text" name="title">
            <span v-for="message in fieldErrors.title" :key="message" class="field-error">{{ message }}</span>
        </label>
        <button type="submit">Create event</button>
    </form>
</template>
```

- **The client asks for JSON,** so a failed validation is always a `422` here, never the redirect back a server-rendered form gets.
- **`fieldErrors.title`** is typed from `CreateEventInput`, so a misspelt field name is a compile error. A nested field is read by its path, `fieldErrors['attendees.0.email']`, and a misspelt path is a compile error too ([The browser client — The paths `fields` is typed by](./client.md#the-paths-fields-is-typed-by)).
- **A required field sent empty** is worded with the field's `required` message, as a missing one is, since a new app's input transform turns an empty string into `null`.
- **A date** travels as text: send an ISO 8601 instant with its offset, such as `new Date(localValue).toISOString()` for a `datetime-local` input.
- **Any answer outside `2xx` but the validation `422` is thrown:** a `401` as `UnauthenticatedError`, once the client's `onUnauthenticated` has sent the page to sign in; a call the server did not answer within the client's time limit as `RequestTimedOutError`; any other as `RequestFailedError`. Wrap the call in `try` when the page shows such a failure ([The browser client — What is thrown](./client.md#what-is-thrown)).

### Checking the input type against the request

Add one line under the request, and the compiler checks that the input type still describes what the request validates:

```typescript
// modules/Calendar/Interface/Requests/CreateEventRequest.ts, below the class
export type CreateEventInputMatchesRequest = InputMatchesRequest<CreateEventInput, CreateEventRequest>;
```

When they drift apart, that line fails to compile, naming each field: one the input lacks, one the request does not validate, or one whose type the request does not accept. It compares every field, nested ones included, as JSON carries them, and does not compare whether a field is required. It is opt in. The rules are on [Form requests](../validation/form-requests.md#checking-a-browsers-input-type-against-the-request).

---

## One endpoint, file by file

The starter kit's sign-up shows how one endpoint's files pair up: a request and its input type for what the browser sends, and a resource and its JSON type for what comes back.

| File | Holds | Read by |
| --- | --- | --- |
| `Interface/Requests/SignUpRequest.ts` | The rules the input is validated against | The controller |
| `Interface/Requests/SignUpInput.ts` | What the page sends, checked against the request | The page, and the request's `InputMatchesRequest` line |
| `Interface/Resources/UserResource.ts` | How a user is shaped for the response | The controller |
| `Interface/Resources/UserJson.ts` | What the response holds, which the resource returns | The page, and the resource |

```typescript
// modules/Users/Interface/Requests/SignUpInput.ts
export type SignUpInput = {
    readonly email: string;
    readonly password: string;
    readonly passwordConfirmation: string;
    readonly firstName: string;
    readonly lastName: string;
};
```

```typescript
// modules/Users/Interface/Resources/UserJson.ts
export type UserJson = {
    readonly id: number;
    readonly email: string;
    readonly firstName: string;
    readonly lastName: string;
    readonly isEmailVerified: boolean;
};
```

```typescript
// modules/Users/Interface/Resources/UserResource.ts
import type { AuthUser } from 'voltis/auth';
import { Resource } from 'voltis/http';
import type { UserJson } from '@modules/Users/Interface/Resources/UserJson';

export class UserResource extends Resource<AuthUser>
{
    public toJson(user: AuthUser): UserJson
    {
        return {
            id: user.id,
            email: user.email,
            firstName: user.firstName,
            lastName: user.lastName,
            isEmailVerified: user.emailVerifiedAt !== null,
        };
    }
}
```

The page posts a `SignUpInput` and reads a `UserJson`:

```typescript
// modules/Users/resources/pages/SignUp.vue, in the page's script
const response = await client.post<UserJson, SignUpInput>('/action/users/sign-up', input);
```

**What the resource takes.** `UserResource` takes an `AuthUser`, the read-only copy of a user that auth hands out, with no password hash ([Choosing a resource's input](../core-concepts/http/resources.md#choosing-a-resources-input)). A route that reads a table on the tier-1 path gives its resource the table's row, and one on the tier-2 path the DTO its query handler answers.

**An answer built around a resource's output.** `GET /data/users/me` answers who is signed in as `{ user }`, which the controller builds around the resource's output, so the answer has a JSON type and no resource of its own: there is no field of its own to choose, only the resource's output to wrap.

```typescript
// modules/Users/Interface/Resources/CurrentUserJson.ts
import type { UserJson } from '@modules/Users/Interface/Resources/UserJson';

export type CurrentUserJson = {
    readonly user: UserJson | null;
};
```

```typescript
// modules/Users/Interface/Controllers/UserController.ts, in me()
const currentUser: CurrentUserJson = { user: UserResource.make(context.user) };

return context.response.json(currentUser);
```

The type on `currentUser` makes the compiler hold the controller to what the page reads, as the resource's return type does for its own output.

---

## A page of rows

A `/data` route that paginates sends the framework's page envelope. `voltis/client` exports its types, under the names the server's `voltis/pagination` gives them:

```typescript
import type { LinkedPageEnvelope } from 'voltis/client';

const { data: page } = await client.get<LinkedPageEnvelope<CalendarEventJson>>('/data/calendar/events');
```

See [The browser client — A page of rows](./client.md#a-page-of-rows).

## A record the page needs as it loads

A page usually reads its data once it is shown. A page that needs a record before its first paint, to avoid a flash of an empty page, can have the server write it into the shell with [`jsonDataBlock()`](../views/escaping.md#data-for-a-script), from a server route that answers that page's address, and read it in the page:

```typescript
// Illustrative — in the <head> of a shell view the page's own server route answers with
html`${ this.jsonDataBlock('calendar-event', this.props.event) }`
```

```typescript
// in the page's <script setup lang="ts">
const initialEvent = JSON.parse(document.getElementById('calendar-event')?.textContent ?? 'null') as CalendarEventJson | null;
```

The data is read once, as the page loads: moving to the page within the app makes no request, so the page still reads its data from `/data` when the block is not there.

## One address answering a page and JSON

Keeping pages and data at separate addresses is the recommended shape. An app that wants one address to answer both chooses per route: the client sends `Accept: application/json`, and a browser loading a page sends `text/html`. [`context.respondTo()`](../core-concepts/http/content-negotiation.md#responding-in-multiple-formats-respondto) picks the branch and adds `Vary: Accept` itself; a route that branches on `request.wantsJson()` adds it with `response.vary('Accept')`, so a cache keeps the two answers apart ([The Vary header](../core-concepts/http/vary.md)).

---

## Related

- [The browser client](./client.md) — every method, what it hands back and what it throws.
- [Resources](../core-concepts/http/resources.md#choosing-a-resources-input) — choosing what a resource takes.
- [Module structure](../architecture/module-structure.md) — DTOs, and the layers a resource's input comes from.
- [Pages and routing](./pages-and-routing.md) — the pages the data is read for.
- [Resources](../core-concepts/http/resources.md) — shaping what a `/data` route sends.
- [Form requests](../validation/form-requests.md) — validating what a page sends, and `InputMatchesRequest`.
- [What browser code may import](./browser-and-server-code.md) — why the shared types import nothing.
