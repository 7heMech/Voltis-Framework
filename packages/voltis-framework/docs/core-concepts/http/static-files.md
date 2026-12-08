# Static files

`public/` is the one folder of an app a browser can request a file from. A file there is served at its path under the folder, with no route to write: `public/img/logo.png` is `/img/logo.png`, and `public/robots.txt` is `/robots.txt`.

```tree
public/
  favicon.ico          ← served at /favicon.ico
  robots.txt           ← served at /robots.txt
  img/logo.png         ← served at /img/logo.png
  build/               ← served under /build/: the front end's build, which voltis build writes
```

Nothing under `modules/`, `shared/`, `config/` or any other folder is reachable by URL, whatever the path a request names. Browser code under a `resources/` folder reaches the browser only through the front end's build, which writes it to `public/build/` (see [Assets and Vite](../../frontend/assets-and-vite.md)).

---

## What is served

A `GET` or a `HEAD` whose path names a file of `public/` is answered with that file. Every other request goes on to routing.

- **Ahead of routing.** A file wins over a route of the same path, so the route is never reached by a `GET` or a `HEAD`. The server warns as it starts when a route with no parameters has the same path as a file, naming each path: *"A file in the public folder has the same path as a GET route. The file is served, and the route is never reached by a GET or a HEAD. Remove or rename one of the two."*
- **Exactly by path.** The case of every letter matters, on every platform. A folder is not a page: `/img` and `/img/` serve nothing, since there are no directory indexes. A name with accented letters is requested in the form its name has on disk.
- **Only files found as the server started.** The server reads the folder once as it starts, and serves only the files it found. A request's path is looked up in that list; it is never joined to a folder on disk, so no path, `..` and encoded forms included, can reach a file outside `public/`.

### What is never served

- **A file or folder whose name starts with a dot,** at any depth: `.env`, `.git/`, `.DS_Store`. The one exception is a `.well-known` folder directly inside `public/`, for the files other services look for there (`/.well-known/security.txt`).
- **A symbolic link,** to a file or to a folder, anywhere inside `public/`, so a deploy that links `public/uploads` to a shared folder serves nothing from it. A file reached through a link made after the server started is refused too. `public/` itself may be a link, since that is where the app says its files are.
- **Anything outside the folder.**

---

## The headers a file is sent with

| Header | Value |
| --- | --- |
| `Content-Type` | From the file's extension, with `; charset=utf-8` for text |
| `ETag` | A weak validator made from the file's size and modification time |
| `Last-Modified` | The file's modification time |
| `Cache-Control` | `public, no-cache`: any cache may keep the file, and asks whether it changed before each use |
| `Cache-Control`, under `/build/` | `public, max-age=31536000, immutable`: the build puts a hash of each file's content in its name, so a changed file has another name, and the old one may be kept for a year |

- **A repeat request** that sends the validator back (`If-None-Match` or `If-Modified-Since`) gets a `304` with no body.
- **`HEAD`** gets the headers a `GET` would, its `Content-Length` included, and no body.
- **`Range`** is answered by Bun with a `206` and the bytes asked for. A range tied to a version of the file with `If-Range` gets the whole file when that is not the version on disk.

Voltis hashes nothing itself: the year-long caching is for `/build/` alone, whose names Vite makes. A file of your own that changes keeps `no-cache` and is checked each time.

---

## What runs around a file

A public file is answered as the last step of the [global middleware](../middleware.md#registering-global-middleware) stack, and its response is finalised as every response is:

- **Applied:** the global middleware, [CORS](./cors.md) (so a font another site loads gets the app's CORS headers), the [security headers](./security-headers.md) and the `X-Request-Id` header. The [request log](../../logging/request-logging.md) records a file too, since its middleware is global in a new app.
- **Not applied:** anything a route or a group declares. A file has no route, so no group middleware runs: no session is started and no cookie is set, whatever group a page of the same site is in.

A static `.html` file is sent as it is on disk. Under a content security policy that uses a nonce it gets the policy header, but its tags carry no nonce, so its inline scripts and styles are blocked. Render a page that needs them as a [view](../../views/index.md).

### Leaving files out of the request log

Every request for a file writes a record to the request log, the front end's build included. To leave a folder out, add it to `logging.requests.exclude` with `/*` after its path:

```typescript
// config/logging.ts
requests: {
    exclude: ['/build/*', '/img/*', '/favicon.ico'],
},
```

The entries the list takes are on [Request logging — Path exclusions](../../logging/request-logging.md#path-exclusions).

---

## Adding a file while the server runs

In development (`app.environment` is `development`), a request that found no file and no route has the folder read again, at most once a second, so a file added while the server runs is served from the next request after that. An app with a route that answers every path, and every other environment, needs a restart to see a new file. Under [`voltis dev`](../../console/dev.md), a change under `public/` restarts the server anyway.

---

## Deploying

A production build does not hold `public/`: the server reads the folder from disk, beside `dist/`. Ship both, and ship them from one `voltis build`, so the front end's files in `public/build/` and the manifest the server reads match. See [Production builds](../../deployment/production-builds.md).

---

## What to watch

- **A route hidden by a file.** The start-up warning names it; rename one of the two.
- **A link deployed into `public/`.** It serves nothing. Copy the files in, or serve them from a bucket or a CDN.
- **A file only a server view uses.** Vite does not build it, so put it in `public/` and link it by its path, or import it from a front-end entry so the build includes it.

---

## Related

- [Assets and Vite](../../frontend/assets-and-vite.md) — the front end's build in `public/build/`, and the tags a view writes to load it.
- [Caching](./caching.md) — the cache headers every other response gets, which are private by default.
- [Request lifecycle](../../architecture/request-lifecycle.md) — where a public file is answered among the kernel's steps.
- [Request logging](../../logging/request-logging.md#path-exclusions) — leaving the files of a folder out of the request log.
- [Production builds](../../deployment/production-builds.md) — shipping `public/` beside `dist/`.
- [Security headers](./security-headers.md) — the headers a file is sent with, and why a static `.html` file's inline scripts are blocked under a nonce policy.
