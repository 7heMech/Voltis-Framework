# Building with Vue

How Voltis recommends building a Vue front end. A new app's starter kit and the example app are both built this way, so they are the example to read. This page is short on purpose: [Vue's own documentation](https://vuejs.org/guide/introduction.html) is where to learn Vue, and [Vue Router's](https://router.vuejs.org/) where to learn its router. These pages say how a Vue app sits in a Voltis one.

---

## The recommended way

### Components

- **Vue 3, in TypeScript.** Every component is a single-file component with `<script setup lang="ts">` and the Composition API, and every other browser file is a `.ts` file. A component without `lang="ts"` is not type-checked.
- **`ref()` for reactive state,** by default. `reactive()` is the cleaner choice for an object whose fields are always used together, such as a form's values, and is never reassigned as a whole.
- **One component per `.vue` file,** holding its template, its `<script setup>` and its `<style scoped>`, so everything about the component is in one place.
- **Pages in a module's `resources/pages/`,** the module's own components beside them, and components several modules' pages use in `shared/resources/components/`, as the starter kit's `CodeInput.vue` is.

### Routing

- **One route list per module,** in its `resources/routes.ts`, typed `PageRoute[]`, which `shared/resources/router.ts` gathers.
- **Every route carries its `meta`,** with the page's title and what the page needs of sign-in ([Pages and routing — Route meta](./pages-and-routing.md#route-meta)).
- **One global guard reads it,** `router.beforeEach()`, as the starter kit's check for a signed-in user and a verified address does.

### Talking to the server

- **One `VoltisClient` for the whole app,** in `shared/resources/client.ts`, whose `onUnauthenticated` and `onEmailUnverified` deal with a lost sign-in and an address that is not verified in one place ([The browser client](./client.md)).
- **Pages read data from the app's own `/data` routes, and send changes to `/action` routes,** each typed by the plain type file beside the server's resource or request ([Data and forms](./data-and-forms.md)).

### Styles

- **What every page shares** (forms, banners, a page's frame) goes in `shared/resources/app.css`, which the entry imports once.
- **What belongs to one component** goes in its own `<style scoped>`.

### Checking

- **Check the types** with `bun run typecheck:resources` on every change, since a build does not check them.

## Where things live

In a module's `resources/` folder:

```tree
modules/Calendar/resources/
  routes.ts                   ← the module's pages, for the Vue router
  pages/
    CalendarIndex.vue         ← a page: PascalCase, no suffix
    CalendarEvent.vue
  components/
    EventCard.vue             ← a piece several of the module's pages use
  calendar-helpers.ts         ← logic the pages import
  assets/
    calendar-icon.svg         ← a file a component imports
```

And in `shared/resources/`, what every module's pages share: the entry (`main.ts`), `App.vue`, the router, the client, who is signed in (`auth.ts`), what happens to an error no code caught (`UncaughtErrors.ts`), the not-found page, components several modules use (`components/`), and styles every page uses (`app.css`, which the entry imports).

A page's component is loaded by its route with `() => import(…)`, so each page is its own file in the build, fetched when the page is first opened.

---

## Keeping a page thin

A page component shows data and handles what the visitor does. Logic that grows past that moves out of it, into a plain `.ts` file beside it: a function, a class, or a composable that holds reactive state for several components.

```typescript
// modules/Calendar/resources/calendar-helpers.ts
import type { CalendarEventJson } from '@modules/Calendar/Interface/Resources/CalendarEventJson';

export function sortEvents(events: readonly CalendarEventJson[]): CalendarEventJson[]
{
    return [...events].sort((first, second) => first.date.localeCompare(second.date));
}
```

```vue
<script setup lang="ts">
import { computed } from 'vue';
import { sortEvents } from './calendar-helpers';

// ...
const orderedEvents = computed(() => sortEvents(events.value));
</script>
```

The example app's `modules/Streaming/resources/` is a worked case: its page's script is a class of its own, with the stream reading in classes beside it.

## A component that has outgrown its file

Both ways out are choices for a component that has outgrown its file, not the norm.

**A lot of CSS:** move it to a stylesheet beside the component, and take it in with `src`, which keeps it scoped to the component:

```vue
<style scoped src="./CalendarIndex.css"></style>
```

**A lot of logic:** move it to a `.ts` file beside the component and import it, as above. A `<style>` block can be moved out whole with `src`, but Vue does not allow `<script setup src="…">`, so the `<script setup>` block always stays in the `.vue` file: keep it short, and have it import the long logic.

**The rule both follow:** the moved file is browser code, so it lives under a `resources/` folder and imports nothing the server runs on ([What browser code may import](./browser-and-server-code.md)).

---

## A visitor's HTML

Vue escapes everything written with `{{ }}`, and sets a bound attribute as its value, never as HTML. It does not check a URL's scheme, though: a visitor's address bound to `:href` can be `javascript:…`, which runs when the link is clicked. Link to the app's own pages with `RouterLink`, and check the scheme of a visitor's address (`http:` or `https:`) before binding it, as the server's views do for you ([Escaping — URLs](../views/escaping.md#urls)).

`v-html` writes a string as HTML, unescaped, so it is the one place a page shows a visitor's HTML, and it is where escaping is the app's job. Clean the HTML on the server with the [sanitiser](../views/sanitising-html.md) before a `/data` route sends it, and show only that with `v-html`:

```vue
<!-- body was cleaned by HtmlSanitiser before the server sent it -->
<article class="comment" v-html="comment.body"></article>
```

Never pass a visitor's text to `v-html` as it was sent.

## State shared between pages

A value several pages share is read from the server once and kept where every page can reach it. **Voltis recommends [Pinia](https://pinia.vuejs.org/)** for this: Vue's official store library, kept by the Vue team, and the one Vue recommends in place of Vuex. Write one store per concern.

Add it with `bun add pinia`, and install it in the entry, before the router:

```typescript
// shared/resources/main.ts, abridged
import { createPinia } from 'pinia';
import { createApp } from 'vue';
import App from '@shared/resources/App.vue';
import { router } from '@shared/resources/router';

const app = createApp(App);

app.use(createPinia());
app.use(router).mount('#app');
```

A store written with `defineStore()`, here the signed-in user:

```typescript
// shared/resources/stores/currentUser.ts
import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import type { UserJson } from '@modules/Users/Interface/Resources/UserJson';

export const useCurrentUserStore = defineStore('currentUser', () =>
{
    const user = ref<UserJson | null>(null);
    const isSignedIn = computed(() => user.value !== null);

    function setUser(signedInUser: UserJson): void
    {
        user.value = signedInUser;
    }

    function forgetUser(): void
    {
        user.value = null;
    }

    return { user, isSignedIn, setUser, forgetUser };
});
```

A component calls `useCurrentUserStore()` in its `<script setup>`. A router guard calls it inside the guard, which runs once Pinia is installed, never at the top of a file.

**The starter kit keeps its one piece of shared state without Pinia.** `shared/resources/auth.ts` is a plain reactive object, so a new app starts with no dependency for it. An app that adds Pinia moves `auth.ts` into a store, rather than keeping the two side by side.

**State on the server.** A reactive object made at the top of a file, as `auth.ts` is, exists once per process. Voltis renders no Vue page on the server, so in the browser that is once per visitor, and safe. If Vue pages were rendered on the server, every request would share it, which Pinia's own documentation warns about: such state would have to become a store made for each request.

---

## Errors no code caught

`shared/resources/UncaughtErrors.ts` deals with an error no code caught: a mistake in a page's code, or a promise nothing waited for. It logs the error to the browser's console and shows a banner asking the person to reload. A page whose code a new deploy removed is loaded afresh instead ([Production builds — Deploys and files that are gone](../deployment/production-builds.md#deploys-and-files-that-are-gone)).

To send these errors to an error-monitoring service as well, add the call to `record()`, which every such error passes through once:

```typescript
// shared/resources/UncaughtErrors.ts, in the class
private record(error: unknown, source: string): void
{
    console.error(`An error no code caught, from ${source}:`, error);
    this.state.hasOccurred = true;

    errorMonitor.report(error, { source });
}
```

`errorMonitor` stands for the service's own browser library, set up as its documentation says.

---

## Related

- [Data and forms](./data-and-forms.md) — reading and changing data from a page.
- [The browser client](./client.md) — the one client every page calls the server through.
- [The starter kit](../auth/starter-kit.md) — a new app's pages, built this way.
- [Pages and routing](./pages-and-routing.md) — a page's route on each side.
- [What browser code may import](./browser-and-server-code.md) — the rule every browser file follows.
- [Keeping views simple](../views/keeping-views-simple.md) — the same advice for a server-rendered view.
- [Sanitising HTML](../views/sanitising-html.md) — cleaning a visitor's HTML before `v-html` shows it.
