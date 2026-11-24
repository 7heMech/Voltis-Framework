# Building with Vue

What Voltis recommends for a Vue front end. It is short on purpose: [Vue's own documentation](https://vuejs.org/guide/introduction.html) is where to learn Vue, and [Vue Router's](https://router.vuejs.org/) where to learn its router. These pages say how a Vue app sits in a Voltis one.

---

## The defaults

- **Vue 3, in TypeScript.** Every component is a single-file component with `<script setup lang="ts">`, and every other browser file is a `.ts` file. A component without `lang="ts"` is not type-checked.
- **One component per `.vue` file,** holding its template, its `<script setup>` and its `<style scoped>`, so everything about the component is in one place. That is right most of the time.
- **Pages read data through `voltis/client`,** from the app's own `/data` routes, and send changes to `/action` routes ([Data and forms](./data-and-forms.md)).
- **Check the types** with `bun run typecheck:resources`, which a build does not do.

## Where things live

In a module's `resources/` folder:

```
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

And in `shared/resources/`, what every module's pages share: the entry (`main.ts`), `App.vue`, the router, the client, the not-found page, and styles every page uses (`app.css`, which the entry imports).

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

A value several pages share, the signed-in user's name say, is read from the server once and kept in a module of the browser's code that pages import, such as a composable holding a `ref`. Voltis prescribes no state library; Vue's own reactivity covers most apps, and Pinia is Vue's own choice when an app needs more.

---

## Related

- [Data and forms](./data-and-forms.md) — reading and changing data from a page.
- [Pages and routing](./pages-and-routing.md) — a page's route on each side.
- [What browser code may import](./browser-and-server-code.md) — the rule every browser file follows.
- [Keeping views simple](../views/keeping-views-simple.md) — the same advice for a server-rendered view.
- [Sanitising HTML](../views/sanitising-html.md) — cleaning a visitor's HTML before `v-html` shows it.
