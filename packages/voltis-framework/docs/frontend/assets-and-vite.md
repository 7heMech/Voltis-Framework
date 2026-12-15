# Assets and Vite

The front end is built by Vite, through the `voltis()` plugin, and a server view loads it with `this.assets()`, naming an entry by its path from the app's root:

```typescript
// shared/Interface/Views/AppShellView.ts, in its <head>
${ this.assets('shared/resources/main.ts') }
```

From a build, `assets()` writes the tags that load the built files. In development, while the Vite development server runs, it writes tags that load the entry from that server instead, so a change to a browser file shows in the page at once.

> **Every entry is listed in two places, and both change together.**
>
> A file a view loads with `this.assets('modules/Shop/resources/main.ts')` is also listed in `entries` in `vite.config.ts`, written exactly the same way:
>
> - a new entry is added to both;
> - a renamed or moved entry is changed in both;
> - an entry no view loads any more is taken out of both.
>
> The build runs before any page renders, so it cannot see the `assets()` calls. A missed entry works in development, where Vite serves any file, and throws `AssetEntryNotFoundError` from a production build, naming `entries`. Run `bun voltis build` once before a deploy to catch one.

---

## `vite.config.ts`

```typescript
import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';
import { voltis } from 'voltis/vite';

export default defineConfig({
    plugins: [
        voltis({ entries: ['shared/resources/main.ts'] }),
        vue(),
    ],
});
```

`voltis({ entries, devServerUrl? })` fits the build to the server. It sets these, over whatever the config's own values are, since the server reads the conventions and not the config:

- **The build** is written to `public/build`, with Vite's manifest, and its files are addressed under `/build/`, which the server serves from `public/`.
- **`public/`** is the server's folder, so Vite copies nothing from it into the build.
- **`@modules` and `@shared`** resolve in browser code as they do on the server.
- **The development server has a fixed address,** since pages and their content security policy are given it: the port the config names (`server.port`), or `--port`, or `5173`, and never the next free one. A port of `0`, which asks for any free port, is refused with `UnusableDevelopmentServerAddressError`.
- **The browser's code imports no server code,** in a page's bundle and in each worker's, so the plugin also sets `worker.plugins`, adding its checks to any worker plugins the config names ([What browser code may import](./browser-and-server-code.md)).

`entries` lists every file a view loads by name, as a path from the app's root, with no leading `./` or `/`. `devServerUrl` gives pages another address for the development server, for a browser that reaches it by another name than `localhost`.

This file is the one file of an app with a default export, since Vite reads its config from nowhere else. It is the switch for the whole front end: an app without it has none, and `bun voltis build` and `bun voltis dev` skip the front end and say so.

---

## What `assets()` writes

**From a build,** in the order a browser should meet them:

- a `<link rel="stylesheet">` for each stylesheet the entry brings;
- a `<script type="module">` for the entry itself;
- a `<link rel="modulepreload">` for each chunk the entry imports, so the browser fetches them at once. A page the router loads lazily is not preloaded: Vite preloads its chunks itself when it is opened.

**In development,** while the Vite development server runs, a module script for Vite's own client, which updates the page in place, and one for the entry, both from the development server.

- **One link per file in a page.** A layout, a view and a component can each call `assets()` for an entry of their own; a file two of them share is linked once.
- **Each tag carries the request's nonce** when the content security policy uses one, and the first call writes a `csp-nonce` meta tag Vite's own code reads (below).
- **Where the tags land.** Each file's tag is written where the first call that reached it was, and a view renders before the layout it returns. So a page's own `assets()` call writes the shared files where the page's content is, in the `<body>`. Call `assets()` from the layout, or [push it to the head's stack](../views/layouts-and-components.md#stacks) from a view or a component, so its tags are in the `<head>`:

  ```typescript
  this.pushTo('head', html`${ this.assets('modules/Shop/resources/cart.ts') }`);
  ```

| Error | When |
| --- | --- |
| `AssetEntryNotFoundError` | The entry is not written as a path from the app's root, there is no file at that path, or, against a build, it is not in `entries` |
| `AssetManifestMissingError` | There is no build and no development server running |
| `AssetManifestInvalidError` | The build's manifest cannot be read or is not in Vite's shape. Read as the server starts, so it stops `serve` before any request, while a command never reads it |

---

## Development and a build, side by side

- **Stop Vite, and the same pages load the build,** if there is one: the Vite development server's plugin writes its address to `storage/framework/vite.hot` while it runs, and pages load from it only while that file is there.
- **In development,** the server reads the address and the build's manifest again when they change, so a new build is used without a restart.
- **In production,** the manifest is read once, as the server starts, and no address file is read at all: only `APP_ENV=development` points pages at a development server.
- **A stale address file.** A development server that was killed leaves `vite.hot` behind, and pages go on pointing at a server that is gone. Delete the file, or start `bun voltis dev`, which clears it.

## The content security policy

A policy with `'nonce-{csp-nonce}'` in `script-src` and `style-src`, as the starter's has, is enough for a built front end, with or without `'self'`: the renderer stamps the nonce on the tags `assets()` writes, and Vite's code in the browser takes it from the `csp-nonce` meta tag for the tags it adds itself, the styles it injects in development and the stylesheets of a lazily loaded page in a build.

**In development,** while the Vite development server runs and `app.environment` is `development`, the policy sent is widened to reach it: its address is added to `script-src`, `style-src`, `connect-src` (with its `ws:` address, for updates), `img-src` and `font-src`, and `blob:` to `worker-src`. A directive the policy lacks starts from the one a browser reads in its place, so nothing the policy allowed is dropped.

- Inline styles still need the nonce, or `'unsafe-inline'`: Vite adds a stylesheet a script imports as a `<style>` tag, which carries the nonce.
- A policy a handler writes on the response itself is not widened.
- No other environment is widened, whatever files are on disk.

The policy's settings are on [Security headers](../core-concepts/http/security-headers.md#content-security-policy), and what a page loads beyond the front end on [Views — Security](../views/security.md#what-a-policy-blocks).

### Module preload in older browsers

Vite adds its preload polyfill only to an HTML entry, and a Voltis entry is a script, so it does not get it. Without it, Safari before 17 and Firefox before 115 ignore the preload links: the page still works, and its chunks are fetched as the script reaches them. An app that supports those browsers adds the polyfill at the top of its entry:

```typescript
// shared/resources/main.ts, first line
import 'vite/modulepreload-polyfill';
```

Its requests are `fetch()` calls, so `connect-src` must allow the app's own origin, which `default-src 'self'` does when `connect-src` is not set.

---

## A file only a server view uses

Vite builds only what an entry imports. A stylesheet, an image or a script that only a server view uses is not built, so either:

- put it in [`public/`](../core-concepts/http/static-files.md) and link it by its path, `/css/site.css`; or
- import it from a front-end entry, so the build includes it, and load that entry with `assets()`.

---

## In a container

Vite's development server listens on the machine's own loopback address, which a container's published port cannot reach. Uncomment `server: { host: true }` in `vite.config.ts`, which the template ships commented out, to have it listen on every address; that also opens it to the local network, so leave it off where it is not needed. The address file still names `localhost`, which is where the host's browser reaches the published port. The rest of running in a container is on [`voltis dev`](../console/dev.md#in-a-container-and-on-macos).

---

## An app below a path

An app with a front end is served at the root of its address. Below a path, an `app.url` such as `https://example.com/shop`, links and redirects follow the path, but the front end does not: the tags `assets()` writes, the paths in the built files, and the paths a page's own scripts use, the router's and the client's, all start at the root, so the pages load without their scripts and styles. The server warns as it starts:

```
'app.url' has a path, and the application has a front end. Its links and redirects go under that path, but its front end does not: … Serve an application with a front end at the root of its address.
```

---

## Deploying

`bun voltis build` builds the front end first, into `public/build/`, then the server bundle into `dist/`. Deploy `dist/` and `public/` together, from the same build, so the manifest the server reads names the files beside it. An app whose server runs from its source instead, by hand, builds the front end alone, with `bunx vite build`, which writes the same `public/build/`, and ships it with the source. See [Running your app](../getting-started/running-your-app.md#in-production).

---

## Related

- [Running your app](../getting-started/running-your-app.md) — developing with `dev`, and building for production.
- [`voltis dev`](../console/dev.md) — the Vite development server beside the app's, and the reload after a restart.
- [Layouts and components](../views/layouts-and-components.md#stacks) — pushing an entry's tags to the `<head>`.
- [What browser code may import](./browser-and-server-code.md) — the plugin's guard on the browser's imports.
- [Security headers](../core-concepts/http/security-headers.md#content-security-policy) — the policy, the nonce and the development widening.
- [Static files](../core-concepts/http/static-files.md) — `public/`, where the build is served from.
