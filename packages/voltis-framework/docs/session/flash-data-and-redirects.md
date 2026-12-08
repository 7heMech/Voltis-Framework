# Flash data and redirects

Flash data is a value the session keeps for the next request only: a "Saved" notice for the page a redirect leads to, or a form's errors and input for the form it sends the visitor back to. The request after that removes it, with nothing for your code to clean up.

```typescript
// Illustrative — NoticeSession is a schema of your own, on a route with a session
return context.redirect
    .with(NoticeSession.status, 'Your changes were saved.')
    .route('settings.show');
```

---

## Flashing a value

| Method | What it does |
|---|---|
| `flash(key, value)` | Stores `value` for this request and the next one only |
| `reflash()` | Keeps every value the request before flashed for one more request |
| `keep(...keys)` | Keeps the named values the request before flashed for one more request |

A flashed value is read like any other, with `get(key)`, on the request that flashed it and on the next one. The request after that no longer sees it.

```typescript
// Illustrative — in a controller action on a route with a session
context.session.flash(NoticeSession.status, 'Saved');

// On the next request:
const notice = context.session.get(NoticeSession.status);   // 'Saved'
```

`reflash()` and `keep()` are for a request that passes the visitor on again before the notice is shown, such as a redirect that leads to another redirect.

A flash goes through a typed key, as `put()` does, and follows the same rules for [what a value may hold](./using-the-session.md#what-a-value-may-hold).

---

## Errors and input for a form

Two kinds of flash data are built in, so a form sent back with mistakes can show its errors and fill its fields in again.

| Method | What it does |
|---|---|
| `flashErrors(errors)` | Flashes validation errors, an `ErrorBag` or messages by field |
| `errors()` | The errors the request before flashed, by field; empty when it flashed none |
| `flashInput(input)` | Flashes a request's input |
| `oldInput()` | The input the request before flashed; empty when it flashed none |

**By default flashed input holds no password, no token and no file.** `flashInput()` leaves out, at any depth:

- every field whose name contains an entry of `session.input.neverFlashContaining` (by default `password` and `token`). Case does not matter: `Password`, `newPassword` and `reset_token` are all left out;
- every field whose whole name is an entry of `session.input.neverFlash` (empty by default), whatever its case;
- a form's own `_token` field, whatever those lists hold;
- every uploaded file.

Input that cannot be stored once those are removed, such as a string holding a NUL character, is refused with a `SessionValueError` naming its place in the input (`input.profile.bio`).

---

## The redirect helpers

`context.redirect` has three helpers that flash for the request the redirect leads to. Each returns the redirector, so they chain ahead of `to()`, `route()` or `back()`:

| Helper | Flashes | Read on the next request with |
|---|---|---|
| `with(key, value)` | `value` under a schema's key | `context.session.get(key)` |
| `withErrors(errors)` | an `ErrorBag`, or messages by field | `context.session.errors()` |
| `withInput(input)` | the input, by default without passwords, tokens or files | `context.session.oldInput()` |

`withInput()` takes the input, because reading a request's body is asynchronous and a redirect is not: pass `await context.request.body.all()`.

The helpers need a session: on a route with none they throw what `context.session` throws (`SessionNotStartedError`). `back()` needs none, and its own rules are on [Redirects](../core-concepts/redirects.md#going-back): it follows the `Referer` header only when it names a page of your application.

---

## A form round trip

A contact form posts to one action, which sends the visitor back with errors and input when the form is incomplete, and on to a thank-you page when it is not. The form's page reads what was flashed:

```typescript
// modules/Contact/Interface/Controllers/ContactController.ts
import { Controller, bindController } from 'voltis/http';
import type { Context, HttpResponse } from 'voltis/http';
import { v } from 'voltis/validation';

import { NoticeSession } from '@shared/Interface/Session/NoticeSession';

const contactForm = v.schema({
    email: v.string().required().email(),
    message: v.string().required(),
});

export class ContactControllerDefinition extends Controller
{
    public async show(context: Context): Promise<HttpResponse>
    {
        return context.response.json({
            notice: context.session.get(NoticeSession.status) ?? null,
            errors: context.session.errors(),
            input: context.session.oldInput(),
        });
    }

    public async send(context: Context): Promise<HttpResponse>
    {
        const input = await context.request.body.all();
        const result = await v.validateWithoutThrow(input, contactForm);

        if (result.success === false)
        {
            return context.redirect
                .withErrors(result.errors)
                .withInput(input)
                .back({ fallback: '/contact' });
        }

        // … send the message …

        return context.redirect
            .with(NoticeSession.status, 'Thank you, your message was sent.')
            .route('contact.show');
    }
}

export const ContactController = bindController(ContactControllerDefinition);
```

A page that renders HTML reads the same three values to show the notice, mark each field's errors, and fill each field with `oldInput()`. A route that answers JSON to a script usually has no use for any of this: a failed validation there is a `422` with the errors in its body, which `request.validate(...)` gives you ([Validation](../validation/index.md)).

The redirect in `send()` above is written out to show the pieces. An action that calls `await context.request.validate(...)` and lets the `ValidationException` leave it gets the same redirect from the framework, when the form was submitted by a browser: [the default handler sends the visitor back](../core-concepts/exception-handling.md#a-failed-form-validation-is-redirected-back) with the errors and the input flashed, and answers a script with the `422`.

The form itself, a view that shows the notice, marks each field's errors with `this.errors()`, fills each field with `this.old()` and carries the CSRF token with `this.csrfInputField()`, is on [Views — Forms](../views/forms.md).

---

## Related

- [Views — Forms](../views/forms.md) — the form a redirect back returns to, written as a view with `old()`, `errors()` and the CSRF field.
- [Redirects](../core-concepts/redirects.md) — `back()`, `to()`, `route()` and the rest of `context.redirect`.
- [Using the session](./using-the-session.md) — reading and writing values, and what a value may hold.
- [Session schemas](./schemas.md) — declaring the keys `with()` and `flash()` take.
- [Messages and errors](../validation/messages-and-errors.md#the-errorbag) — the `ErrorBag` `withErrors()` takes.
- [Configuration](./configuration.md#flashed-input) — `session.input.neverFlashContaining` and `session.input.neverFlash`.
- [Security](./security.md#flashed-input) — why flashed input holds no password, no token and no file by default.
- [Exception handling — A failed form validation is redirected back](../core-concepts/exception-handling.md#a-failed-form-validation-is-redirected-back) — the redirect, with errors and input flashed, that the framework makes for a browser's form.
