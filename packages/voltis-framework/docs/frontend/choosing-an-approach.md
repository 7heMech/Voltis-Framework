# Choosing an approach

Voltis builds a front end as a Vue single-page application by default, and renders HTML on the server with views. An app can use either, both, or neither.

---

## A Vue single-page application (the default)

A new app is one. The server answers each page address with the shell, Vue shows the page, and pages read and change data through JSON routes.

- **Choose it for** an application: pages that react as the visitor works, forms checked as they are typed, data that changes without a reload.
- **What it needs:** the starter as it is: `vite.config.ts`, the `resources/` folders, the shell view and its routes, and `bun run dev` to develop.
- **Read:** [Pages and routing](./pages-and-routing.md), [Data and forms](./data-and-forms.md).

## Server-rendered views

Each page is a [view](../views/index.md), rendered whole on the server and sent as HTML. A form posts, and a failed validation sends the browser back with its messages.

- **Choose it for** pages that are mostly content, pages that must work without JavaScript, and simple forms.
- **What it needs:** nothing of the front end's tooling. A view can still load a front-end entry with `this.assets()` for a script or a stylesheet of its own.
- **Read:** [Views](../views/index.md), [Forms](../views/forms.md).

## Both in one app

One app can serve Vue pages and server-rendered pages side by side, as the example app does: its calendar is a Vue application, and its subscribe form and streaming demo are views.

- **A page belongs to Vue** when it is part of the application a visitor works in.
- **A page belongs to a view** when it is a document: a landing page, a legal page, an error page, a form that posts and redirects.
- The two share the session, the CSRF token and the content security policy. A view is answered by its own route; a Vue page by a route that answers with the shell.

## No front end

An app that serves only an API, or only JSON to another front end, has no Vite config file, no `resources/` folders and no shell. `bun voltis dev` then runs the server alone, and `bun voltis build` builds the server alone, each saying so. Removing the front end from a new app is on [Running your app](../getting-started/running-your-app.md#an-app-without-a-front-end).

## Another framework or library

Nothing stops an app from building its front end with another framework or library, with its own build: Voltis serves the built files from [`public/`](../core-concepts/http/static-files.md), its JSON routes, the session and its cookie.

What such an app does without:

- the starter's shell, router and pages, and these pages' guidance;
- the `voltis()` Vite plugin's set-up, `this.assets()` reading the build's manifest, and the reload after a restart under `dev`, unless the front end is built with Vite and loaded through the plugin.

`voltis/client` still works there: it needs nothing but a build that bundles TypeScript for the browser.

Voltis supports Vue 3 alone today, so choosing another front end is the app's own decision.

---

## At a glance

| | Vue SPA | Server-rendered views | No front end |
| --- | --- | --- | --- |
| Pages rendered | In the browser, by Vue | On the server, by views | None |
| Data | JSON routes, through `voltis/client` | A view's props | JSON routes |
| Forms | Checked in the page, a `422`'s messages shown | Posted, redirected back with messages | — |
| Needs `vite.config.ts` | Yes | Only for a script or a stylesheet of its own | No |
| Develop with | `bun run dev` | `bun run dev` | `bun run dev` |

---

## Related

- [The front end](./index.md) — the statement of aim, and where the browser's code lives.
- [Views](../views/index.md) — server-rendered pages.
- [Running your app](../getting-started/running-your-app.md) — developing and building each kind of app, and removing the front end.
- [Static files](../core-concepts/http/static-files.md) — `public/`, where any front end's built files are served from.
