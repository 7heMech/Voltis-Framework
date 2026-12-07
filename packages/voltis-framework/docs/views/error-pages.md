# Error pages

When a browser's request fails, the framework answers with an HTML error page: its own built-in page, or a view of the app's for that status. Map views to statuses with `errorViews` on the HTTP kernel:

```typescript
// bootstrap/HttpKernel.ts
import { HttpKernelDefinition } from 'voltis/http';
import { NotFoundView } from '@shared/Interface/Views/Errors/NotFoundView';
import { ServerErrorView } from '@shared/Interface/Views/Errors/ServerErrorView';

export class HttpKernel extends HttpKernelDefinition
{
    protected override readonly errorViews = {
        404: NotFoundView,
        500: ServerErrorView,
    };
}
```

Write `errorViews` with no type annotation, as above: its keys are checked as the app boots.

---

## An error view

An error view is an ordinary view in `shared/Interface/Views/Errors/` that takes `ErrorViewProps` from `voltis/http`, and can return the app's own layout:

```typescript
// shared/Interface/Views/Errors/NotFoundView.ts
import type { ErrorViewProps } from 'voltis/http';
import { View, html } from 'voltis/view';
import { SiteLayout } from '@shared/Interface/Views/Layouts/SiteLayout';

export class NotFoundView extends View<ErrorViewProps>
{
    public render(): SiteLayout
    {
        return new SiteLayout({
            title: 'Not found',
            content: html`
                <h1>Page not found</h1>
                <p>${ this.props.message }</p>
                <p><a href="${ this.route('home') }">Back to the front page</a></p>
                ${ this.props.requestId === null ? null : html`<p class="muted">Request ${ this.props.requestId }</p>` }
            `,
        });
    }
}
```

| Prop | Holds |
| --- | --- |
| `status` | The response's status |
| `message` | What went wrong, without the status: `Not Found`, `Internal Server Error`, or, for an `HttpException`, its `clientMessage`, which is its own message unless it was given one for the client ([What the client is told](../core-concepts/exceptions.md#what-the-client-is-told)) |
| `fieldErrors` | Each field's messages for a failed validation, and empty for every other error |
| `requestId` | The [request's id](../core-concepts/http/request.md#the-requests-id), for a visitor to quote when reporting the failure; `null` when `http.requestId.errorResponses` or `http.requestId.enabled` is off |

A view may take no props at all, and is then given none. An error view is given only what the built-in page shows, so for a `500` the message is the generic one, never the error's own.

## A view for every other status

`default` maps one view to every status no other key names:

```typescript
protected override readonly errorViews = {
    404: NotFoundView,
    default: ErrorView,
};
```

A status with no view of its own and no `default` gets the built-in page.

---

## Where error views apply

- **Applied:** wherever the default handler renders an HTML page: an exception no handler of the app's claimed, and a request that matched no route (`404`) or no method (`405`).
- **Not applied:**
  - a client that wants JSON, which gets the JSON error body;
  - an exception a handler of the app's own rendered, which answers as that handler chose;
  - a browser's page request that matched no route when the app has a [fallback route](../core-concepts/routing.md#the-fallback-route), which answers it instead. A Vue app's own not-found page is shown that way, and the server's `404` view for a `404` a route throws, or an unmatched request the fallback does not answer.

## An error view has no session

An error view never reads the session, whichever route failed, so one view behaves the same for a path with no route, which never had a session, and for a route that did. The form helpers `old()`, `errors()`, `csrfInputField()` and `csrfMetaTag()` throw in it. `route()` and `url()` work.

So a layout shared by ordinary pages and error views must not call a form helper unconditionally. A layout that writes the CSRF meta tag for its pages takes a prop saying whether to:

```typescript
// in the layout's <head>
${ this.props.writesCsrfToken ? this.csrfMetaTag() : null }
```

## When an error view fails

A view that throws as it renders gives way to the built-in page, so a broken error view never costs a visitor the error page. The failure is logged once for each view class, for the life of the server process, on the `HTTP` channel:

```
[HTTP] ERROR  An error view failed to render, so the framework's built-in error page was sent in its place. …
  context={ view="NotFoundView", status=404, error="…", stack="…" }
```

In a minified build the log names the view by its mangled class name, unless the view declares `public static readonly displayName = 'NotFoundView'`.

## The built-in page

The built-in page is a card with the status, the message, each field's messages for a failed validation, and the request's id. It names no colour of its own, so it is drawn in the browser's own colours, light or dark as the visitor's device is set. Under a content security policy that uses a nonce, its `<style>` block carries the nonce.

---

## What the boot checks

A key that is not `default` or a status from 400 to 599, a value that is not a view class, and a key mapped twice fail the boot with `InvalidErrorViewMappingError`, naming the key.

---

## Related

- [Exception handling — Your own error pages](../core-concepts/exception-handling.md#your-own-error-pages) — the reference for error views, beside the rest of the default handler's rendering.
- [Layouts and components](./layouts-and-components.md) — the layout an error view returns.
- [Request — The request's id](../core-concepts/http/request.md#the-requests-id) — the id an error page shows, and its settings.
- [Pages and routing](../frontend/pages-and-routing.md) — the fallback route, and a Vue app's not-found page beside the server's.
- [Kernels](../system/kernels.md) — the HTTP kernel `errorViews` is declared on.
