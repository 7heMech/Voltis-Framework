# The front end

Voltis's front end is Vue. A new app is a Vue 3 single-page application, written in TypeScript and built with Vite, and that is what the framework's starter, tooling and documentation are made for. Beside it, Voltis renders HTML on the server with its own [view layer](../views/index.md), for pages that need no JavaScript application, and the two work together in one app.

Vue is the only front-end framework Voltis supports directly today. Others may be supported in future. Nothing stops an app from using another framework or library with its own build: Voltis serves its files and its data, and leaves that tooling to the app.

Voltis is built to work with Vue 3 and TypeScript, and that is what we recommend. Choosing another front end is an app's own decision, made knowing that the framework supports Vue 3 alone today, and that its front end is written in TypeScript.

---

## Where the browser's code lives

**`resources/` is everything the browser runs; `Interface/Views/` is everything the server renders.**

```tree
modules/Calendar/
  Interface/
    Routes/
      calendar.pages.ts        ← the pages' addresses, read by both sides
      calendar.routes.ts       ← the server's routes: each page, and /data and /action
    Resources/
      CalendarEventJson.ts     ← what a /data route answers with, read by both sides
  resources/                   ← browser code
    routes.ts                  ← the module's pages, for the Vue router
    pages/
      CalendarIndex.vue
      CalendarEvent.vue
    assets/
      calendar-icon.svg        ← a file a page imports, built with it
shared/
  Interface/Views/AppShellView.ts   ← the one page the Vue application starts in
  resources/
    main.ts                    ← the front end's entry
    App.vue
    router.ts                  ← every module's routes, and the not-found page
    client.ts                  ← the browser client every page calls the server through
    pages/NotFound.vue
public/                        ← the one folder a browser can request files from
  favicon.ico                  ← served as it is, at /favicon.ico
  build/                       ← the front end's build, which Vite writes
```

- A module keeps its own pages and components in its `resources/` folder, and the app's entry, router and shared components live in `shared/resources/`.
- Nothing under `modules/` or `shared/` is reachable by URL. Browser files reach the browser only through Vite's build: nothing under a `resources/` folder is served by its path, scanned for the server's classes, or bundled into the server.
- `resources/` is not `Interface/Resources/`, which holds the server's [API resources](../core-concepts/http/resources.md) that shape JSON.

---

## How a file reaches the browser

An image, a font or a stylesheet a page uses lives beside the code that uses it: in its module's `resources/` folder, under `assets/` by convention, or in `shared/resources/` when the pages of several modules use it. A page imports it as it imports code, and the import gives the address to load it from:

```vue
<script setup lang="ts">
import iconUrl from '@modules/Calendar/resources/assets/calendar-icon.svg';
</script>

<template>
    <img :src="iconUrl" alt="">
</template>
```

- **Vite builds only what is imported.** A file is built when the entry, a page, a component, a stylesheet's `url(…)`, or a Vue template's `src` that names it by a relative path, imports it, directly or through another file. A file nothing imports is never built, and so never served.
- **In development,** the Vite development server serves the file when the page asks for it.
- **In a build,** Vite writes it to `public/build/assets/`, with a hash of its content in its name (`calendar-icon-B4kq9Tx2.svg`), and the import gives that file's address, under `/build/assets/`. The server serves it from `public/`, and browsers may keep it for a year, since a changed file gets a new name. A file under 4 KiB is written into the built code itself instead, as a `data:` address, which the content security policy must allow: the starter's allows it for images (`img-src`), not for fonts (`font-src`).
- **A file with an address of its own,** one that must never change, such as `favicon.ico`, `robots.txt` or a file another site links to, goes in the root `public/` instead, and is served as it is, at its path ([Static files](../core-concepts/http/static-files.md)). So does a file only a server view uses, unless an entry imports it ([Assets and Vite — A file only a server view uses](./assets-and-vite.md#a-file-only-a-server-view-uses)).

### What is public

- **Every file in the root `public/` can be fetched by anyone,** at its path, with no route, no session and no check of who is asking. Put only files meant for every visitor there.
- **Every file browser code imports is public too.** It is built into `public/build/`, and the page's scripts name it, so anyone who loads the page can fetch it. Import only files meant for every visitor, and keep a file only some visitors may see out of both, since neither checks who is asking.
- **Everything written into browser code can be read,** since its built scripts are files anyone can fetch, so secrets stay on the server. That includes a variable in `.env` whose name starts with `VITE_`: Vite writes its value into the build wherever browser code reads it, so never give a secret such a name. No other variable in `.env` reaches the browser.
- **Nothing under `modules/` or `shared/` is reachable by URL,** whatever path a request names, and neither is a file in `public/` whose name starts with a dot, or one reached through a symbolic link ([Static files — What is never served](../core-concepts/http/static-files.md#what-is-never-served)).

---

## How a Vue page reaches the browser

1. **The browser asks for a page,** `/calendar` say. The server answers every page address with one HTML page, the *shell*: an `AppShellView` that loads the front end with `this.assets()`.
2. **Vue starts in the shell,** reads the address, and shows the page its router names for it.
3. **The page asks the server for its data,** with `voltis/client`, from a JSON route such as `/data/calendar/events`.
4. **Moving between pages** is Vue's own work after that. The server is asked only for data, until the browser loads a page afresh.

A page's address therefore has a route on both sides: the Vue router's, which shows the page, and the server's, which answers the address with the shell. [Pages and routing](./pages-and-routing.md) shows both.

## Supported versions

A new app pins its front-end packages and TypeScript to exact versions in its `package.json`: the versions this release of Voltis is built and tested with. TypeScript is pinned with them because `vue-tsc` runs on it, and it type-checks the server too, against the framework's own types.

| Package | Version |
|---|---|
| `vue` | 3.5.45 |
| `vue-router` | 5.5.1 |
| `vite` | 8.3.8 |
| `@vitejs/plugin-vue` | 6.0.11 |
| `vue-tsc` | 3.3.14 |
| `typescript` | 6.0.3 |

When to change one is the app's own decision. A newer release may work, but these are the versions Voltis is tested with. Before changing one, read this section in the docs of the Voltis version the app runs, which an installed app also holds at `node_modules/voltis/docs/frontend/index.md`. After changing one, run both type-checks and `bun run build`.

---

## Pages

- [Choosing an approach](./choosing-an-approach.md) — a Vue SPA, server-rendered views, both, no front end, or a front end of your own.
- [Pages and routing](./pages-and-routing.md) — a page's route on each side, the fallback route, not-found pages and page titles.
- [Data and forms](./data-and-forms.md) — reading and changing data from a page, `/data` and `/action`, and the types both sides share.
- [The browser client](./client.md) — `voltis/client`: its methods, what it hands back and throws, and why it calls the app's own server only.
- [What browser code may import](./browser-and-server-code.md) — the files the browser reads from the server's side, the guards, and the front end's type-check.
- [Assets and Vite](./assets-and-vite.md) — `vite.config.ts`, loading an entry with `assets()`, development and a build, and the content security policy.
- [Building with Vue](./building-with-vue.md) — what Voltis recommends for a Vue front end.
- [Web analytics](./web-analytics.md) — analytics for your pages, such as Cloudflare's traffic analytics and Web Analytics, and the content security policy each needs.
- [Not here yet](./not-here-yet.md) — what a front end may look for that is not built yet, and what to do today.

To run a front end while developing, see [`voltis dev`](../console/dev.md); to build one for production, [Running your app](../getting-started/running-your-app.md).
