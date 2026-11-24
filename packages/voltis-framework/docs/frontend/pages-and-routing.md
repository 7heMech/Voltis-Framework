# Pages and routing

Any page of a Vue app can be the first one a browser loads: from a bookmark, a shared link, or a refresh. So the server answers every page address with the shell, the one HTML page the Vue application starts in, and Vue reads the address and shows the page. Once the app runs, Vue moves between pages itself and asks the server only for data.

A page therefore has a route on each side:

- **the server's,** which answers the page's address with the shell, with a `200`;
- **the Vue router's,** which shows the page's component at that address.

---

## Adding a page

A new page needs four things. For a calendar's index page:

**1. Its address, once, in the module's pages file**, which both sides read:

```typescript
// modules/Calendar/Interface/Routes/calendar.pages.ts
export const calendarPages = {
    index: '/calendar',
    show: '/calendar/:id',
} as const;
```

**2. Its component,** in the module's `resources/pages/`:

```vue
<!-- modules/Calendar/resources/pages/CalendarIndex.vue -->
<script setup lang="ts">
// the page's code
</script>

<template>
    <main class="page">
        <h1>Calendar</h1>
    </main>
</template>
```

**3. Its route for the Vue router,** in the module's `resources/routes.ts`, with the title the browser shows:

```typescript
// modules/Calendar/resources/routes.ts
import type { PageRoute } from '@shared/resources/PageRoute';
import { calendarPages } from '@modules/Calendar/Interface/Routes/calendar.pages';

export const calendarRoutes: PageRoute[] = [
    {
        path: calendarPages.index,
        name: 'calendar.index',
        component: () => import('@modules/Calendar/resources/pages/CalendarIndex.vue'),
        meta: { title: 'Calendar' },
    },
];
```

and the module's list added to `shared/resources/router.ts`:

```typescript
const routes: PageRoute[] = [
    ...welcomeRoutes,
    ...calendarRoutes,
    // the not-found route stays last
];
```

**4. Its route on the server,** answering the address with the shell:

```typescript
// modules/Calendar/Interface/Routes/calendar.routes.ts
router.group({ middleware: [HttpGroup.Web] }, (group) =>
{
    group.get(calendarPages.index, AppShellController.show).name('calendar.index');
});
```

A component loaded with `() => import(…)` is its own file in the build, loaded when the page is first opened.

---

## The recommended set-up: each page declared, and the fallback for every other address

Declare each page on the server, as above, and register the [fallback route](../core-concepts/routing.md#the-fallback-route) for every other address:

```typescript
// shared/Interface/Routes/shell.routes.ts
router.group({ middleware: [HttpGroup.Web] }, (group) =>
{
    group.fallback(AppShellController.showNotFound);
});
```

- **A page's address answers `200`** with the shell, and Vue shows the page.
- **Any other address answers `404`** with the same shell, and Vue's not-found route, the last in `router.ts`, shows the not-found page. The status is true, so crawlers and monitoring read the address as missing.
- **A request that is not for a page,** a script's `fetch()` of a missing `/data` route say, gets the plain `404` as JSON. The fallback answers only a `GET` or `HEAD` that asks for HTML.

### A page that checks something first

A page declared on the server can check something before the page loads, and answer `404` when it is not there:

```typescript
// in CalendarController
public async showPage(context: Context): Promise<HttpResponse>
{
    const event = await this.findEvent(context.request.params.id);

    return context.response.view(
        AppShellView,
        { hasSession: context.hasSession() },
        event === null ? HttpStatus.NOT_FOUND : HttpStatus.OK
    );
}
```

```typescript
group.get(calendarPages.show, CalendarController.showPage).name('calendar.show');
```

The page still reads the event itself, and shows "no such event" when its `/data` route answers `404`; the server's status makes the address's answer true for a browser that loaded it directly.

### When the two lists drift

The server's page routes and the Vue router's routes are kept one to one, through the pages file. When they drift:

- **A page Vue has and the server lacks** still shows, since the fallback answers its address with the shell, but under a `404`.
- **A page the server has and Vue lacks** shows Vue's not-found page, under a `200`.

### The session in the shell

The shell writes the session's CSRF token, for `voltis/client` to send back, when its route has a session. So the page routes and the fallback go in a group that runs the session middleware, `HttpGroup.Web` in a new app.

The starter registers them outside that group, so a new app runs with no database: sessions are stored in one. Once the app has its database and its sessions table (`bun voltis session:install-table`), move the page routes and the fallback into the web group, as the comment in `shared/Interface/Routes/shell.routes.ts` says.

---

## The alternative: the fallback alone

The fallback route alone, answering every address with the shell and a `200`, and Vue's not-found page for an unknown address, keeps a single route list, Vue's:

```typescript
router.group({ middleware: [HttpGroup.Web] }, (group) =>
{
    group.fallback(AppShellController.show);
});
```

The cost: an unknown address answers `200`, which crawlers and monitoring read as a real page, and the server can check nothing before a page loads.

---

## What a pages file may hold

A pages file is read by both routers, so it holds only what both read alike:

| Written | The server | Vue Router | In a pages file |
| --- | --- | --- | --- |
| `/calendar` | the path | the path | Yes |
| `/calendar/:id` | a parameter | a parameter | Yes |
| `/calendar/:id?` (at the end) | an optional parameter | an optional parameter | Yes |
| `/calendar/:id(\\d+)` | a constrained parameter | a constrained parameter | Yes, for a simple pattern |
| `*`, `**` | a wildcard | not the same | No: write each side's own |
| `:path(.*)*`, `:id+` | not the same | a repeated parameter | No |

A pages file imports nothing, since the browser reads it ([What browser code may import](./browser-and-server-code.md)).

---

## Page titles

Each Vue route declares its page's title in `meta.title`. `PageRoute`, in `shared/resources/PageRoute.ts`, makes it required, so a route without one fails the front end's type-check. The starter's router writes the browser's title once it has moved to a page: the page's title, then the app's name, which the shell writes in its `application-name` meta tag from `app.name`.

```
Calendar · Voltis example app
```

A server-rendered page's title comes from its layout, as the example app's `SiteLayout` writes `${ title } · ${ app.name }`, so the two kinds of page read alike.

## Two not-found pages

An app with a Vue front end has two pages that look alike:

- **Vue's not-found page** (`shared/resources/pages/NotFound.vue`), shown for an address no route has, under the fallback route's `404`.
- **The server's `404` view**, mapped with [`errorViews`](../views/error-pages.md), shown when a route throws a `404` itself, or for an unmatched request the fallback does not answer.

Style them alike, so a visitor sees one not-found page.

---

## Related

- [Routing — The fallback route](../core-concepts/routing.md#the-fallback-route) — what the fallback answers, and the rules it keeps.
- [Data and forms](./data-and-forms.md) — what a page reads and changes, under `/data` and `/action`.
- [What browser code may import](./browser-and-server-code.md) — the pages file and the other server files the browser reads.
- [Error pages](../views/error-pages.md) — the server's own error views.
- [Assets and Vite](./assets-and-vite.md) — how the shell loads the front end.
