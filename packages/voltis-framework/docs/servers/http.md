# HTTP server

Voltis serves HTTP through Bun's built-in HTTP runtime. The server is part of the framework's plumbing — you do not construct it yourself, register it, or import any server-related class in userland. Configure the listener via two `app.*` config keys, call `app.run()`, and the framework opens the listener and dispatches every incoming request through the [kernel pipeline](../system/kernels.md).

## Configuration

The HTTP listener reads two values from the global config tree:

| Key | Default | Env var | Notes |
|---|---|---|---|
| `app.hostname` | `127.0.0.1` | `APP_HOSTNAME` | The interface the server binds to. `127.0.0.1` answers only on the machine itself, which suits development and an app behind a proxy on the same server. In a container, set `0.0.0.0`, which listens on every interface, so the server can be reached from outside the container. |
| `app.port` | `3000` | `APP_PORT` | The TCP port the server listens on. A port below 1024, such as 80, needs privileges on Linux, so a public port is usually a proxy's, in front of the app. |

Both are declared in your app's `env.schema.ts` and read by `config/app.ts` via the `env()` helper. A new app made with `bun create voltis` has these:

```typescript
// env.schema.ts (excerpt)
APP_HOSTNAME: { type: 'string', default: '127.0.0.1' },
APP_PORT:     { type: 'number', default: 3000 },
```

```typescript
// config/app.ts (excerpt)
export const appConfig = {
    hostname: env<string>('APP_HOSTNAME', '127.0.0.1'),
    port: env<number>('APP_PORT', 3000),
    // ...
};
```

Override per environment by setting the env vars in your `.env`, your shell, or your orchestrator's environment configuration:

```bash
# .env, in a container
APP_HOSTNAME=0.0.0.0
APP_PORT=3000
```

Inside Voltis code, read the resolved values via `config()`:

```typescript
const hostname = config<string>('app.hostname');
const port = config<number>('app.port');
```

You will rarely need to read these directly — the framework picks them up during `app.boot()` to wire the listener, and userland code should not need to touch them again at runtime.

## What the server checks as it starts

Before it accepts a request, the server checks its routes against the session and auth, as they will be served:

- **A route that keeps a session and can change something without the CSRF check** is named in a warning on the `Session` channel ([CSRF protection](../session/csrf.md#where-it-runs)).
- **A route that loads the signed-in user, in an app that never called `Auth.configure()`,** stops the server with `AuthNotConfiguredError`, as does an auth mail class the container cannot build, or an empty `app.url` in an app whose auth mail carries links ([Setting up authentication](../auth/setting-up.md)).

[Application boot — During `run()`](../system/application-boot.md#during-run) lists every step.

## HTTPS

The server speaks plain HTTP: an app people reach over HTTPS runs behind a reverse proxy, a load balancer or Cloudflare, which holds the certificate. Serving TLS from Voltis itself is not yet implemented. [HTTPS and TLS](../deployment/https-and-tls.md) shows the set-ups and the settings each needs.

## Reading the bound address

After `app.run()` binds the listener, the address it bound to is available on the `Application`:

| Accessor | Returns |
|---|---|
| `app.serverPort` | The port the listener bound to — the OS-assigned port when `app.port` is `0`. |
| `app.serverUrl` | The full bound URL, e.g. `http://127.0.0.1:3000/`. |

Both throw if read before `app.run()` has bound the listener — there is no address until then. Setting `app.port` to `0` asks the OS for a free ephemeral port (handy in tests and dynamic environments); `serverPort` / `serverUrl` are then how you discover the port that was actually assigned. During a [graceful shutdown](../system/shutdown.md) both accessors stay readable while the HTTP drain is still serving in-flight requests, and throw once the drain completes.

## Request body size ceiling

The listener also receives a hard cap on request-body size, derived from your app's [request size limits](../core-concepts/http/request-size-limits.md):

> ceiling = max(`http.maxBodySize`, the largest route `.maxBodySize(...)` override) + 4 MiB

The ceiling is computed once at start and forwarded to Bun's `maxRequestBodySize`, so a generous upload route is admissible at the transport while the kernel still enforces each route's own effective limit per request. The fixed 4 MiB margin keeps the framework's negotiated `413` answering ahead of Bun's — see [the transport ceiling](../core-concepts/http/request-size-limits.md#the-transport-ceiling). A body beyond the ceiling gets Bun's own terse `413` — refused before the framework runs when its `Content-Length` declares the size, cut off mid-read when it arrives chunked; everything between a route's effective limit and the ceiling receives the framework's negotiated `413` instead. The cap is configured in `config/http.ts` (env var `HTTP_MAX_BODY_SIZE`), not under `app.*`.

## Streaming and long-lived connections

Streamed responses — [`response.stream()`](../core-concepts/http/streaming.md) and [server-sent events](../core-concepts/http/server-sent-events.md) — hold their connection open far longer than a buffered request/response cycle, which touches two timeout layers:

- **The idle timeout.** The server closes a connection that has carried no data for about 35 seconds (the runtime counts in four-second steps, so between 35 and 39): between requests, while a request is arriving, and while a handler has not started its answer. The framework disables that timeout *per request* for responses that stream, so a quiet stream is never killed by the runtime; buffered requests keep the normal timeout, so work that takes longer than that belongs in a stream or a queued job. For **inbound** streaming — a route consuming [`request.bodyStream()`](../core-concepts/http/request-body-streaming.md) — the timeout deliberately stays **on**: it resets on every byte received, so slow-but-live uploads are safe while a sender that goes completely silent mid-body is closed instead of holding the connection open indefinitely.
- **Your reverse proxy's read timeout.** A proxy in front (Nginx defaults `proxy_read_timeout` to 60 seconds) closes upstream connections that stay quiet too long. Event streams handle this with [heartbeat comment frames](../core-concepts/http/server-sent-events.md#heartbeats) — keep `HTTP_SSE_HEARTBEAT_MS` below your proxy's read timeout (the 15-second default clears Nginx's default comfortably). A quiet *raw* stream has no heartbeat: either write periodically or raise the proxy's timeout for that location.

Proxy buffering is handled for you: event streams send `X-Accel-Buffering: no`, which turns off Nginx's per-response buffering without any `nginx.conf` changes. A typical Nginx location for an SSE endpoint therefore needs nothing special — though being explicit documents intent:

```nginx
location /streaming/ {
    proxy_pass http://voltis_upstream;
    proxy_http_version 1.1;
    proxy_read_timeout 60s;   # keep HTTP_SSE_HEARTBEAT_MS below this
}
```

One browser nuance worth knowing: over HTTP/1.1, browsers cap concurrent connections per origin (typically six), and every open `EventSource` holds one. A proxy or load balancer that terminates HTTP/2 towards browsers lifts that ceiling via multiplexing while speaking HTTP/1.1 to Voltis upstream — the standard production topology.

## Today's deployment model

Voltis ships a **single-process HTTP runtime** per `Application` instance. One `app.run()` call opens one Bun HTTP listener on the configured hostname and port.

That single-instance model is actively enforced: every `run()` records the live instance under `storage/framework/` (`server.pid` + a status snapshot) and refuses to start when another live instance already holds that app directory's lock — whether the first was started by `voltis serve`, a raw `bun main.ts`, or detached via [`server:start`](../console/detached-server.md#the-single-instance-guard). A port held by a *foreign* process is a separate, equally loud failure: the bind throws a typed `PortInUseError` naming the address (and, because the runtime reports every bind failure identically, also naming the other possible causes — an unassignable hostname or a privileged port — with the native error attached).

Both refusals surface in your `main.ts` as typed errors from one exported family — catch them around `app.run()`:

```typescript
import { ServerError, ServerAlreadyRunningError, PortInUseError } from "voltis/server";

try
{
    await app.run();
}
catch (error)
{
    if (error instanceof ServerError)
    {
        // ServerAlreadyRunningError carries existingPid + pidFilePath;
        // PortInUseError carries hostname + port with the native bind
        // error as its cause. One instanceof catches the whole family.
    }

    throw error;
}
```

As it starts, the server reads `public/` and, when the app has a front end, the build's manifest, and logs two warnings on the `Server` channel when they apply: a `GET` route hidden by a [public file](../core-concepts/http/static-files.md) of the same path, and an `app.url` with a path in an app that has a front end, which is served at the root of its address ([Assets and Vite](../frontend/assets-and-vite.md#an-app-below-a-path)). A manifest that cannot be used stops the start.

An entry that calls `app.run()` itself serves HTTP only. Queue workers are separate processes, run through `bun voltis queue:work` or through an entry that calls `app.runFromCommandLine()`, as a new app's `main.ts` does: each hands a worker's lease thread over before anything boots. A worker started from an entry that boots without doing so fails at its start, its lease thread refused with `LeaseThreadBootRefusedError` ([Workers](../queue/workers.md)).

Cluster, multi-process, and load-balanced models are planned for the post-v1 release cycle. They will be **additive** — your `app.*` config keys, your kernel definitions, and your userland code will not need to change to adopt them. The current single-process model is best understood as the simplest end of the eventual deployment spectrum, not as a long-term contract.

WebSocket support is also planned for a later release and will live alongside the HTTP runtime under this section of the docs.

---

## Related

- [HTTPS and TLS](../deployment/https-and-tls.md) — serving the app over HTTPS from behind nginx, a load balancer or Cloudflare.
- [Detached server management](../console/detached-server.md) — running this listener as a managed background process, the instance files behind the single-instance guard, and `server:status` stats.
- [Kernels — Exception handler resolution](../system/kernels.md#exception-handler-resolution) — what runs between "a request arrives at the listener" and "a response is written back".
- [Graceful shutdown](../system/shutdown.md) — `app.shutdown()` (and `SIGTERM` / `SIGINT`) stop the listener with a bounded, stream-aware drain: in-flight requests get a shared window to finish, new arrivals are refused `503`, and open event streams are ended proactively.
- [Config and env in production](../deployment/config-and-env-in-production.md) — how `APP_HOSTNAME` and `APP_PORT` are read in production builds.
- [Response streaming](../core-concepts/http/streaming.md) — the streamed responses the long-lived-connection handling above exists for.
- [Server-sent events](../core-concepts/http/server-sent-events.md) — event streams, heartbeats, and the proxy-safe headers they send by default.
- [Request body streaming](../core-concepts/http/request-body-streaming.md) — inbound streaming with `request.bodyStream()`, and why the idle timeout stays on for it.
- [Request size limits](../core-concepts/http/request-size-limits.md) — the `http.maxBodySize` cap and per-route overrides behind the transport ceiling above.
- [Trusted proxies and forwarded headers](../core-concepts/http/trusted-proxies.md) — running this server behind a reverse proxy or load balancer: resolving the real client IP and honouring `X-Forwarded-*` only from proxies you trust.
- [Request lifecycle](../architecture/request-lifecycle.md) — what happens between the listener accepting a request and writing the response.
- [Application boot](../system/application-boot.md) — `app.run()` binds this listener at the end of boot.
- [Workers](../queue/workers.md) — queue workers, the processes beside this server, and the entry file their lease thread starts from.
