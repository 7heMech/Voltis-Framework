# Quick start

A new Voltis app is a Vue 3 single-page application, in TypeScript, with a Voltis server behind it. This page takes a new app from its first run to a page of your own, read from a route of your own.

---

## Run it

Make an app with Bun 1.4.5 or a later 1.4 release ([Installation](./installation.md)):

```bash
bun create voltis my-app
```

The command copies the starter, writes `.env`, installs the dependencies and sets the app's key, so the app is ready to start:

```bash
cd my-app
```

```bash
bun run dev
```

`bun run dev` runs [`voltis dev`](../console/dev.md): the app's server, and Vite's development server beside it for the front end. It prints the address to open:

```
The application is at http://127.0.0.1:3000/. The address Vite prints is its own, for the front-end files: open the application's.
```

Open it, and the welcome page shows. Leave `dev` running: a change to a server file restarts the server and reloads the page, and a change to a Vue file updates the page in place.

The welcome page is the `Welcome` module, in `modules/Welcome/`. Its page is `resources/pages/Welcome.vue`, and what it shows comes from `GET /data/welcome`. Build your first module beside it, then delete it, and its line in `shared/resources/router.ts` with it.

---

## Add a page

A Vue page needs its address, its component, and a route on each side. This adds an *About* page to the `Welcome` module.

**1. Its address,** in the module's pages file, which both sides read:

```typescript
// modules/Welcome/Interface/Routes/welcome.pages.ts
export const welcomePages = {
    index: '/',
    about: '/about',
} as const;
```

**2. What the page reads,** a type both sides share, beside the module's resources:

```typescript
// modules/Welcome/Interface/Resources/AboutJson.ts
export type AboutJson = {
    readonly applicationName: string;
    readonly version: string;
};
```

**3. The server's routes:** the page's address answered with the shell, and a route for its data:

```typescript
// modules/Welcome/Interface/Routes/welcome.routes.ts, in registerWelcomeRoutes()
router.get(welcomePages.about, AppShellController.show).name('about');

router.get('/data/about', (context) =>
{
    const about: AboutJson = { applicationName: config.getOrFail<string>('app.name'), version: '1.0.0' };

    return context.response.json(about);
}).name('about.data');
```

**4. The page,** in the module's `resources/pages/`:

```vue
<!-- modules/Welcome/resources/pages/About.vue -->
<script setup lang="ts">
import { onMounted, ref } from 'vue';
import type { AboutJson } from '@modules/Welcome/Interface/Resources/AboutJson';
import { client } from '@shared/resources/client';

const about = ref<AboutJson | null>(null);

onMounted(async () =>
{
    const { data } = await client.get<AboutJson>('/data/about');

    about.value = data;
});
</script>

<template>
    <main class="about">
        <h1>About</h1>
        <p v-if="about">{{ about.applicationName }}, version {{ about.version }}</p>
    </main>
</template>
```

**5. Its route for the Vue router,** with the title the browser shows:

```typescript
// modules/Welcome/resources/routes.ts
export const welcomeRoutes: PageRoute[] = [
    // ...the welcome page's route
    {
        path: welcomePages.about,
        name: 'about',
        component: () => import('@modules/Welcome/resources/pages/About.vue'),
        meta: { title: 'About' },
    },
];
```

Open `/about`. The server answers it with the shell, Vue shows the page, and the page reads `/data/about`. An address with no page, `/nowhere`, shows the not-found page, under a `404`.

What each piece is for is on [Pages and routing](../frontend/pages-and-routing.md) and [Data and forms](../frontend/data-and-forms.md).

---

## Or render it on the server

The same page as a [server-rendered view](../views/index.md), with no Vue: a view, and a route that answers with it.

```typescript
// modules/Welcome/Interface/Views/AboutView.ts
import { View, html } from 'voltis/view';
import type { Template } from 'voltis/view';

type AboutViewProps = {
    readonly applicationName: string;
};

export class AboutView extends View<AboutViewProps>
{
    public render(): Template
    {
        return html`
            <!doctype html>
            <html lang="en">
                <head>
                    <meta charset="utf-8">
                    <title>About</title>
                </head>
                <body>
                    <h1>About ${ this.props.applicationName }</h1>
                </body>
            </html>
        `;
    }
}
```

```typescript
// in registerWelcomeRoutes(), in place of the shell route
router.get(welcomePages.about, (context) =>
{
    return context.response.view(AboutView, { applicationName: config.getOrFail<string>('app.name') });
}).name('about');
```

The value is escaped for where it sits, so a name holding `<script>` is shown as text. Take the page out of the Vue router's list when the server renders it.

---

## Next

- [Installation](./installation.md) — what is needed, what `bun create voltis` does, the editor, and versions.
- [Running your app](./running-your-app.md) — how to develop with Voltis, and how to run an app in production.
- [Project structure](./project-structure.md) — every folder and file of a new app.
- [The front end](../frontend/index.md) — building the Vue application.
- [Authentication quick start](../auth/quick-start.md) — signing people in, with the starter kit a new app already holds.
- [Views](../views/index.md) — pages rendered on the server.
- [Domain-driven design and MVC](../architecture/ddd-and-mvc.md) — the ideas an app's structure is built on, for a reader new to them.
- [Module structure](../architecture/module-structure.md) — a module's layers, for the code behind a page.
- [Building with AI agents](./ai-agents.md) — the guidance an AI coding agent reads in a new app.
