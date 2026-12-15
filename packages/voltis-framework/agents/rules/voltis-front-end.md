# Voltis front end

This is guidance for an AI agent building an application with Voltis, shipped with the framework in `node_modules/voltis/agents/rules/`. It is not a rule for working on the framework itself.

Read it before adding a page, a Vue component or a server-rendered view, or before changing `vite.config.ts`.

A new app is a Vue 3 single-page application, in TypeScript, built by Vite. The server answers every page address with one HTML page, the shell (`shared/Interface/Views/AppShellView.ts`); Vue reads the address and shows the page, and the page reads and changes data through JSON routes with `voltis/client`. A server-rendered view is the other way to make a page, for one that needs no JavaScript application. One app can use both. A module's browser code is in its `resources/` folder, and what every module's pages share (the entry, `App.vue`, the router, the client, `auth.ts`, `PageRoute.ts`) is in `shared/resources/`.

## A page, on both sides

A page's address is written once, in a page-path file both routers read. It holds plain paths, `:id` parameters, a trailing `:id?` and simple constraints, never a wildcard or a repeated parameter, which the two routers read differently:

```ts
// modules/Orders/Interface/Routes/orders.pages.ts
export const ordersPages = {
    place: '/orders/new',
} as const;
```

The Vue router's side is the module's `resources/routes.ts`, typed `PageRoute[]`:

```ts
// modules/Orders/resources/routes.ts
import type { PageRoute } from '@shared/resources/PageRoute';
import { ordersPages } from '@modules/Orders/Interface/Routes/orders.pages';

export const ordersRoutes: PageRoute[] = [
    {
        path: ordersPages.place,
        name: 'orders.place',
        component: () => import('@modules/Orders/resources/pages/PlaceOrder.vue'),
        meta: { title: 'Place an order', requiresAuth: true },
    },
];
```

- **The server's side** is one route in `orders.routes.ts`, outside every group: `router.get(ordersPages.place, AppShellController.show).name('orders.pages.place');`. Then add `ordersRoutes` to the list in `shared/resources/router.ts`, before the not-found route, which stays last.
- **Keep the two lists one to one.** A Vue page with no server route still opens, through the fallback route, but under a `404`; a server route with no Vue route shows Vue's not-found page under a `200`.
- **`meta.title` is required,** and becomes the browser's title. `requiresAuth` sends a visitor who is not signed in to the sign-in page, `requiresVerifiedEmail` sends a user whose address is not verified to the verify page, and `usesAuth` marks a page that is part of signing in. They only spare a visitor a refused page: the protection is the middleware on the server's `/data` and `/action` routes (`HttpGroup.Auth`, `RequireVerifiedEmailMiddleware`).
- **Page routes sit outside the web group,** so a page opens before the app has a database, and the shell carries no CSRF token. The client fetches one from `/data/csrf-token` before the first request that needs it.

## Reading and changing data

A page reads from `/data/…` routes and changes things through `/action/…` routes, which `voltis-http.md` covers. It types each answer with the `<Name>Json.ts` file beside the server's resource, and what it sends with the `<Name>Input.ts` file beside the server's request:

```vue
<!-- modules/Orders/resources/pages/PlaceOrder.vue -->
<script setup lang="ts">
import { reactive, ref } from 'vue';
import type { FieldErrors } from 'voltis/client';
import type { StoreOrderInput } from '@modules/Orders/Interface/Requests/StoreOrderInput';
import type { OrderJson } from '@modules/Orders/Interface/Resources/OrderJson';
import { client } from '@shared/resources/client';

const form = reactive({ sku: '', quantity: 1 });
const fieldErrors = ref<FieldErrors<StoreOrderInput>>({});
const notice = ref<string | null>(null);
const problem = ref<string | null>(null);

async function placeOrder(): Promise<void>
{
    fieldErrors.value = {};
    problem.value = null;

    try
    {
        const response = await client.post<OrderJson, StoreOrderInput>('/action/orders', { sku: form.sku, quantity: form.quantity });

        if (response.ok === false)
        {
            fieldErrors.value = response.error.fields;

            return;
        }

        notice.value = `Order ${response.data.id} was placed.`;
    }
    catch (placeError)
    {
        problem.value = 'Your order could not be placed. Try again.';
        console.error('The order page could not post to /action/orders.', placeError);
    }
}
</script>

<template>
    <main class="page">
        <h1>Place an order</h1>
        <form @submit.prevent="placeOrder">
            <label class="field">
                <span class="field-label">Product code</span>
                <input v-model="form.sku" type="text" name="sku">
                <span v-for="message in fieldErrors.sku" :key="message" class="field-error">{{ message }}</span>
            </label>
            <label class="field">
                <span class="field-label">Quantity</span>
                <input v-model.number="form.quantity" type="number" name="quantity" min="1">
                <span v-for="message in fieldErrors.quantity" :key="message" class="field-error">{{ message }}</span>
            </label>
            <button class="button" type="submit">Place order</button>
        </form>
        <p v-if="notice" class="notice">{{ notice }}</p>
        <p v-if="problem" class="problem">{{ problem }}</p>
    </main>
</template>
```

- **Every call goes through the one client,** `client` from `shared/resources/client.ts`, a `VoltisClient`. It sends JSON with the session's cookie, and on every method but `GET` the CSRF token, which it fetches and renews itself. It calls the app's own origin only and never follows a redirect.
- **`get()` and `delete()` resolve to `{ ok: true, status, data }`.** `post()`, `put()` and `patch()` resolve to that or to `{ ok: false, status: 422, error }`, where `error` is a `ValidationFailedError` and `error.fields` holds each field's messages. Name the input type as the second type argument, `post<OrderJson, StoreOrderInput>(…)`, so `fieldErrors.quantity` is checked.
- **Every other failure is thrown,** so put each call in a `try`: `RequestFailedError` (with `status` and `body`), `UnauthenticatedError` for a `401`, after the client's `onUnauthenticated` has sent the page to sign in, `EmailUnverifiedError` for a route that needs a verified address, and `RequestTimedOutError` after thirty seconds.
- **Read in `onMounted()`, inside a `try`,** as the starter's `modules/Welcome/resources/pages/Welcome.vue` does: `const { data: page } = await client.get<LinkedPageEnvelope<OrderJson>>('/data/orders');`. A page of rows is a `LinkedPageEnvelope`, or a `LinkedOffsetPageEnvelope` for numbered pages, both from `voltis/client`.
- **The client sends JSON only.** Uploading files through the framework, and reading a stream through the client, are not built yet (`frontend/not-here-yet.md`).

## What browser code may import

- **From the framework, only `voltis/client`.** The rest of Voltis is server code: the build fails with `ServerImportInBrowserCodeError`, and `bun run typecheck:resources` refuses an `import type` of it.
- **From the server's side, only files that import nothing:** a page-path file, a `<Name>Json.ts` beside a resource and a `<Name>Input.ts` beside a request. Such a file has no import at all, not even `import type` from `voltis/*`. Never `config/`, `env.schema.ts`, `.env`, `bootstrap/` or `main.ts`.
- **Anyone can read what browser code holds,** so it holds no secret, and no `.env` variable whose name starts with `VITE_` holds one either.
- **`v-html` shows only HTML the server cleaned with its sanitiser,** and a visitor's address bound to `:href` is checked for an `http:` or `https:` scheme first.
- **Run `bun run typecheck:resources` after every change,** since the build compiles TypeScript without checking it. Every component uses `<script setup lang="ts">`.

## Vite and the build

- **`vite.config.ts` runs `voltis()` from `voltis/vite`** beside `vue()`. Its `entries` list every file a view loads with `this.assets()`, written exactly as that call writes it (`'shared/resources/main.ts'`). An entry missing from `entries` works under `bun run dev` and throws `AssetEntryNotFoundError` from a build.
- **`bun run dev`** runs the server and Vite together. **`bun run build`** builds the front end into `public/build/`, then the server into `dist/`; deploy the two together.
- **`vue`, `vue-router`, `vite`, `@vitejs/plugin-vue`, `vue-tsc` and `typescript` are pinned to exact versions,** the ones Voltis is tested with, listed under *Supported versions* in `../../docs/frontend/index.md`. Change one only when the user asks, after checking that list.
- **An image, font or stylesheet a page imports** lives in its module's `resources/assets/` and is built with it. A file that needs a fixed address, such as `robots.txt`, goes in `public/`.

## Server-rendered views

```ts
// modules/Orders/Interface/Views/OrderFeedbackView.ts
import { View, html } from 'voltis/view';
import type { Template } from 'voltis/view';

type OrderFeedbackViewProps = {
    readonly orderId: number;
};

export class OrderFeedbackView extends View<OrderFeedbackViewProps>
{
    public render(): Template
    {
        return html`
            <!doctype html>
            <html lang="en">
                <head>
                    <meta charset="utf-8">
                    <title>Order feedback</title>
                </head>
                <body>
                    <form method="post" action="${ this.route('orders.feedback.store', { id: this.props.orderId }) }">
                        ${ this.csrfInputField() }
                        <input name="comment" type="text" value="${ this.old('comment') }">
                        ${ this.errors('comment').map((message) => html`<p class="field-error">${ message }</p>`) }
                        <button type="submit">Send</button>
                    </form>
                </body>
            </html>
        `;
    }
}
```

- **A controller answers with `context.response.view(OrderFeedbackView, { orderId })`,** with a status last when it is not `200`. A view is built with `new`, so its data arrives as props, never through its constructor. Views live in `Interface/Views/`.
- **Every `${ value }` is escaped for where it sits.** `null`, `undefined` and `false` write nothing and `true` is refused, so write a condition as ``isShipped ? html`<p>Shipped</p>` : null``, and a list with `map()`.
- **`raw()` writes HTML the app itself wrote. A visitor's HTML goes through `this.sanitise(…)`,** and a page is never built as a string for `response.html()`.
- **The form helpers read the session,** so a view's routes go in the web group. A failed validation sends the browser back to the form, where `this.old()` and `this.errors()` read what was sent and what was wrong.
- **Other helpers:** `this.route()` and `this.url()` for links, `this.jsonDataBlock(id, data)` for data a script reads, `this.assets(entry)` for a front-end entry. Error pages are views too, mapped by status with `errorViews` on the HTTP kernel.
- **A Vue page is rendered in the browser only.** A page whose content must be in its first HTML, for search engines, is a server-rendered view.

## Mistakes to avoid

- A Vue route with no server route, or one address answering both a page and JSON.
- A browser file importing any `voltis/*` path but `voltis/client`, or a server file that does.
- A page-path, `<Name>Json.ts` or `<Name>Input.ts` file with an import.
- A `client.post()` with no input type, or a call with no `try`.
- `meta.requiresAuth` with no middleware on the server's routes behind it.
- `v-html` or `raw()` given a visitor's text as it was sent.

## Read next

- `../../docs/frontend/pages-and-routing.md`: a page's route on each side, the fallback route and route meta.
- `../../docs/frontend/data-and-forms.md`: `/data` and `/action`, and the types both sides share.
- `../../docs/frontend/client.md`: every client method, what it hands back and what it throws.
- `../../docs/frontend/browser-and-server-code.md`: what browser code may import, and the type-checks.
- `../../docs/frontend/assets-and-vite.md`: `vite.config.ts`, `assets()` and the content security policy.
- `../../docs/views/index.md`: views, their helpers, and forms that post and redirect.
- `../../docs/frontend/not-here-yet.md`: what the front end does not have yet, and what to do today.
