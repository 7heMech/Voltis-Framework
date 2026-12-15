# What browser code may import

Browser code lives under a `resources/` folder, and from the framework it imports `voltis/client` and nothing else. The rest of the framework is server code, which a browser cannot run, and some of it holds what must never reach one.

```typescript
// ✅ in a page's <script setup lang="ts">
import { client } from '@shared/resources/client';
import { RequestFailedError } from 'voltis/client';
import type { CalendarEventJson } from '@modules/Calendar/Interface/Resources/CalendarEventJson';

// ❌ refused: server code
import { HttpStatus } from 'voltis/http';
```

Both the build and the front end's type-check enforce it, so a mistake fails where it is written.

---

## Server files the browser reads

Three kinds of file sit on the server's side, beside the class they describe, and are read by the browser as well. Each holds plain values or types, and imports nothing:

| File | Lives | Holds | Read by |
| --- | --- | --- | --- |
| `<name>.pages.ts` | `Interface/Routes/`, beside the module's routes | Each page's address | The server's routes and the Vue router ([Pages and routing](./pages-and-routing.md)) |
| `<Name>Json.ts` | `Interface/Resources/`, beside the resource | What a route answers with | The resource and the page ([Data and forms](./data-and-forms.md)) |
| `<Name>Input.ts` | `Interface/Requests/`, beside the request | What a page sends | The request's check and the page |

Each sits beside the class it describes, so a change to one side is made next to the other. Once a page imports such a file, the file is part of the browser's code, so it imports nothing the server runs on: no `voltis/*` path, not even `import type`.

---

## The guards

**The build and the development server** refuse a value import of server code, through the `voltis()` Vite plugin, before anything of it reaches the browser. It refuses, from a file under a `resources/` folder, or from a server file such a file imports:

- a `voltis` or `voltis/*` path other than `voltis/client`;
- a `#voltis/*` path, the framework's own source;
- `bun`, a `bun:` module, or a `node:` module, which no browser has;
- a file only the server reads: the app's configuration (`config/`, and a module's own `config/`), its environment (`env.schema.ts`, `.env` and every `.env.*`), and the files that start it (`bootstrap/` and `main.ts`). Each can hold secrets or read them, so none may become part of the browser's code.

The server-only files are refused by where the import lands, however it was written: a relative path, an alias such as `@config/app`, or a query such as `?raw`. The names are compared without regard to letter case, and through any symbolic link, and a file is refused whether or not it imports anything itself.

The same checks reach the other ways a file can enter the browser's code:

- **A worker** a page starts with `new Worker(new URL('./search.worker.ts', import.meta.url))` is bundled by Vite apart from the page, and its imports are checked as a page's are. A worker that imports a shared server file, which in turn imports `config/`, fails the build at that file.
- **`new URL('<path>', import.meta.url)`** names a file Vite copies into the build, or, for a small one, writes into the script itself. The file it names is checked as an import is, so `new URL('../../.env', import.meta.url)` fails the build.
- **Every file the build is about to write** is checked last: a script holding a server-only file, or a file of the build made from one, fails the build, with `ServerFileInBrowserBuildError` naming both, before anything is written.

One way is not checked: a file a stylesheet names with `url()` or `@import`. Vite reads it with a resolver of its own, which the plugin is not asked about, and writes a small file into the stylesheet as it is, so neither check sees it. A larger one is written as a file of its own, which the last check refuses. A stylesheet has no reason to name the app's configuration or its environment, so keep its `url()` and `@import` paths to files under `resources/` and `public/`.

The build fails, and the development server shows the error, with `ServerImportInBrowserCodeError` naming the file and the import:

```
"modules/Calendar/resources/pages/CalendarIndex.vue" imports "voltis/http", the framework's server code. From the framework, the browser's code can import "voltis/client" and nothing else.
```

```
"modules/Calendar/resources/pages/CalendarIndex.vue" imports "../../../../config/app", the app's configuration file "config/app.ts". The app's configuration, its environment and the files that start it are read by the server alone, and are never part of the browser's code, since they can hold secrets.
```

**The front end's type-check** refuses an `import type` of server code, which never reaches Vite, since TypeScript removes it before Vite sees the file. `tsconfig.resources.json` sends every `voltis` path but `voltis/client` (and `voltis/vite`, for `vite.config.ts`) to a file that is not a module, so the import fails with its name:

```
File '…/voltis-server-code-cannot-be-imported-by-browser-code.d.ts' is not a module.
```

What to do instead: write the value in a plain file of your own, such as the page's address in the pages file, or a type in a `…Json.ts` file, or take it from `voltis/client` when it is there.

---

## The type-checks

A new app has three tsconfig files:

| File | For |
| --- | --- |
| `tsconfig.json` | The compiler options and the `@` aliases, which Bun reads when it runs the app. It checks no files itself: it names the two below, so an editor gives each file the settings of the one that holds it |
| `tsconfig.server.json` | The server's code: everything but the `resources/` folders, `vite.config.ts`, `public/`, `storage/` and `dist/` |
| `tsconfig.resources.json` | The browser's code: the `resources/` folders and `vite.config.ts`, with the browser's own types (the DOM, Vite's) and the paths that refuse server code |

Check the server's code with:

```bash
bun run typecheck:server
```

which runs `tsc` over `tsconfig.server.json`. A bare `bunx tsc` at the app's root checks nothing, since `tsconfig.json` holds no files.

Check the browser's code with:

```bash
bun run typecheck:resources
```

which runs `vue-tsc` over `tsconfig.resources.json`, so `.vue` files are checked too. Run it before a build: `vite build` compiles TypeScript without checking its types.

### TypeScript first

Voltis is written in TypeScript, on the server and in the browser, and every example is: a `.ts` file, and `<script setup lang="ts">` in every Vue component. JavaScript works, at a cost:

- **On the server,** the framework finds an app's classes by reading `.ts` files, under `modules/` and `shared/`, so a controller, a listener or any class the container must find never lives in a `.js` file.
- **In the browser,** Vite bundles a `.js` file, but `typecheck:resources` does not check it, and a Vue component without `lang="ts"` is not type-checked.

---

## Related

- [Data and forms](./data-and-forms.md) — the `…Json.ts` and `…Input.ts` files in use.
- [Pages and routing](./pages-and-routing.md) — the pages file both routers read.
- [The browser client](./client.md) — `voltis/client`, the one framework path browser code imports.
- [Assets and Vite](./assets-and-vite.md) — the `voltis()` plugin that holds the build's guard.
- [Project structure](../getting-started/project-structure.md) — every file of a new app, the tsconfig files among them.
