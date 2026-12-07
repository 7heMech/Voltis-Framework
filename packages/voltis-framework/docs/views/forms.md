# Forms

A form on a server-rendered page posts to the app, and when what it sent fails validation, the framework sends the browser back to the form, with each field's messages and what was typed. The view shows them with `this.errors()` and `this.old()`. Nothing else is needed: no error handling in the controller, and no JavaScript.

---

## A form and its round trip

The view:

```typescript
// modules/Calendar/Interface/Views/SubscribeView.ts
import { View, html } from 'voltis/view';
import { SiteLayout } from '@shared/Interface/Views/Layouts/SiteLayout';

type SubscribeViewProps = {
    readonly notice: string | null;
};

export class SubscribeView extends View<SubscribeViewProps>
{
    public render(): SiteLayout
    {
        return new SiteLayout({
            title: 'Subscribe',
            content: html`
                <h1>Subscribe to calendar updates</h1>
                ${ this.props.notice === null ? null : html`<p class="notice">${ this.props.notice }</p>` }
                <form method="post" action="${ this.route('calendar.subscribe.store') }">
                    ${ this.csrfInputField() }
                    <label class="field">
                        <span>Name</span>
                        <input name="name" type="text" value="${ this.old('name') }" autocomplete="name">
                        ${ this.errors('name').map((message) => html`<p class="field-error">${ message }</p>`) }
                    </label>
                    <label class="field">
                        <span>Email</span>
                        <input name="email" type="email" value="${ this.old('email') }" autocomplete="email">
                        ${ this.errors('email').map((message) => html`<p class="field-error">${ message }</p>`) }
                    </label>
                    <button type="submit">Subscribe</button>
                </form>
            `,
        });
    }
}
```

The controller, with no error handling of its own:

```typescript
// modules/Calendar/Interface/Controllers/SubscriptionController.ts
public async show(context: Context): Promise<HttpResponse>
{
    return context.response.view(SubscribeView, {
        notice: context.session.get(NoticeSession.status) ?? null,
    });
}

public async store(context: Context): Promise<HttpResponse>
{
    const subscriber = await context.request.validate(SubscribeRequest);

    return context.redirect
        .with(NoticeSession.status, `Thanks, ${subscriber.name}.`)
        .route('calendar.subscribe');
}
```

And the routes, in a group that runs the session middleware, since the helpers read the session:

```typescript
router.group({ middleware: [HttpGroup.Web] }, (group) =>
{
    group.get('/subscribe', SubscriptionController.show).name('calendar.subscribe');
    group.post('/subscribe', SubscriptionController.store).name('calendar.subscribe.store');
});
```

What happens:

1. **The page:** `GET /subscribe` renders the empty form.
2. **The post:** the browser sends `POST /subscribe`. `request.validate()` throws a `ValidationException` when the name or the email is missing or wrong.
3. **The redirect back:** the framework answers a browser's form with a `303 See Other` to the page the form was on, with the messages and the input flashed to the session.
4. **The page again:** the browser fetches the form with a `GET`, and `this.errors('name')` and `this.old('name')` read what was flashed. A reload of that page shows a clean form, since flashed values last one request.

A form that passes is answered with a redirect too, here with a notice, so a reload of the page it lands on does not send the form again.

---

## The form helpers

| Helper | Gives |
| --- | --- |
| `this.old(field)` | What the field held when the form was last submitted, after a failed validation, as text; an empty string otherwise |
| `this.errors(field)` | The field's validation messages, in the order they were raised; an empty list when it has none |
| `this.csrfInputField()` | The hidden `_token` field holding the session's CSRF token |
| `this.csrfMetaTag()` | The `csrf-token` meta tag, for a page whose scripts send requests of their own |

- **A field's name and its path.** A field named with brackets, `address[city]`, is read by its path with dots: `this.old('address.city')`, `this.errors('address.city')`. The first of a list is `tags.0`.
- **What `old()` gives.** Text for a field that held text, a number or a boolean; an empty string for a field that was not submitted, or that held a list or a group of fields. By default, a field whose name contains `password` or `token` is not flashed, nor is an uploaded file, so each always reads as empty: never write `value="${ this.old('password') }"` expecting it back ([Flash data and redirects](../session/flash-data-and-redirects.md#errors-and-input-for-a-form)).
- **They read the session,** so the route must run the session middleware, as `HttpGroup.Web` does in a new app. On a route without it, each throws `SessionNotStartedError`, naming `context.session`. Reading the session also keeps the response out of shared caches, which a page carrying a visitor's input must be.
- **A required field the form sends empty** is worded as required. A new app's input transform turns an empty field into `null`, and one `required` message covers a field that is missing and one sent empty.

### The CSRF token

`this.csrfInputField()` writes the session's CSRF token in a hidden field named `_token`. Put it inside every form that changes something: the web group's [CSRF check](../session/csrf.md) refuses a form sent without it. `this.csrfMetaTag()` writes the same token in the `<head>`, where the [browser client](../frontend/client.md) reads it and sends it back as `X-CSRF-Token`. Each call writes the token in a new disguise, so the two never hold the same text:

```typescript
html`
    <head>
        <meta charset="utf-8">
        ${ this.csrfMetaTag() }
    </head>
`
```

Reading the token stores the session when it had none. A form sent after its session has ended is sent back to its page with a message under `_token`, which `this.errors('_token')` reads ([CSRF protection — A form left open too long](../session/csrf.md#a-form-left-open-too-long)).

---

## When the browser is sent back, and when it gets a `422`

The redirect back is for a browser's form. It happens when all of these hold:

- the request's method is not `GET` or `HEAD`;
- the request asks for an HTML page ([`request.wantsHtml()`](../core-concepts/http/content-negotiation.md#wantshtml-did-the-client-ask-for-a-page)), as a browser's form submission does;
- the request has a session.

Every other request gets the `422` with the messages in its JSON body. A script that asks for JSON gets it, as a Vue page's data and action routes do, so they are untouched by the redirect. So do a bare `fetch()` that states no preference, a `GET` whose query string fails validation, and a route with no session.

- **Where it goes:** to the page the `Referer` header names, when that page is the app's own, and to `/` otherwise. So a form relies on the browser sending `Referer`: a [referrer policy](../core-concepts/http/security-headers.md#referrer-policy) of `no-referrer`, `origin` or `strict-origin` hides the path and sends every redirect back to `/`, and the app logs a warning the first time it happens.
- **How much is flashed:** at most 64 KiB of input, measured as UTF-8 JSON. A larger form, and input the session cannot hold, is sent back with its messages alone, so its fields come back empty.
- **The response varies on `Accept`,** since the same URL answers a script with the `422`.
- **An app's own handler wins.** A `ValidationException` mapped to a handler of the app's own is answered by that handler, as every exception is.

The reference for the rule is [Exception handling — A failed form validation is redirected back](../core-concepts/exception-handling.md#a-failed-form-validation-is-redirected-back).

A form that posts to the same URL it was served from, as the one above does, goes back to its own form. Where `context.redirect.back()` goes for each method and status is on [Redirects — Going back](../core-concepts/redirects.md#going-back).

---

## A form that updates or deletes

An HTML form sends only `GET` and `POST`. To reach a `PUT`, `PATCH` or `DELETE` route from a form, turn on method spoofing in `config/http.ts`:

```typescript
// config/http.ts
allowMethodSpoofing: true,
```

and name the method in the form's address, in its query string:

```typescript
html`
    <form method="post" action="${ this.route('articles.update', { id: this.props.article.id, _method: 'PUT' }) }">
        ${ this.csrfInputField() }
        <input name="title" value="${ this.old('title') || this.props.article.title }">
        <button type="submit">Save</button>
    </form>

    <form method="post" action="${ this.route('articles.destroy', { id: this.props.article.id, _method: 'DELETE' }) }">
        ${ this.csrfInputField() }
        <button type="submit">Delete</button>
    </form>
`
```

`route()` puts a parameter the route's path does not use, `_method` here, in the query string. The request is then handled as a `PUT` or a `DELETE`: routing matches that route, `request.method` reads it, and so does every `is…()` check, CORS's method check and the request log. `request.sentMethod` still reads `POST`, and `_method` stays in `request.query`.

- **Only a real `POST` is changed, only to `PUT`, `PATCH` or `DELETE`, and only from the query string,** never the body. A `GET` is never changed, so following a link cannot run a route that changes something. A `_method` given twice is ignored.
- **It is off by default,** and the same in every environment, so it has no env var. A value that is not `true` or `false` fails the boot with `InvalidMethodSpoofingSettingError`.
- **Turn it on only for routes in the web group.** That group's CSRF middleware judges a request by the method it is handled as, and refuses a form another site posts. A route outside it has no such check: a form on another site can post to it without the browser asking first, and with spoofing on it reaches that route's `PUT`, `PATCH` and `DELETE` too.

A handler that answers a script's `PUT`, `PATCH` or `DELETE` with a redirect gives it `status: 303`, so the browser follows it with a `GET`; a form's `POST` needs nothing special.

---

## Related

- [Exception handling](../core-concepts/exception-handling.md#a-failed-form-validation-is-redirected-back) — the redirect back, as the default handler applies it.
- [Form requests](../validation/form-requests.md) — the request class a form's input is validated against.
- [Flash data and redirects](../session/flash-data-and-redirects.md) — what is flashed, and why a password is not, by default.
- [Redirects](../core-concepts/redirects.md) — `context.redirect`, `back()` and flashing data across a redirect.
- [Request — A form naming another method](../core-concepts/http/request.md#a-form-naming-another-method) — `method` and `sentMethod`, and which to read for what.
- [CSRF protection](../session/csrf.md) — the token the form carries, and checking it.
