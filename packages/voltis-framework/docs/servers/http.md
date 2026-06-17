# HTTP server

Voltis serves HTTP through Bun's built-in HTTP runtime. The server is part of the framework's plumbing — you do not construct it yourself, register it, or import any server-related class in userland. Configure the listener via two `app.*` config keys, call `app.run()`, and the framework opens the listener and dispatches every incoming request through the [kernel pipeline](../system/kernels.md).

## Configuration

The HTTP listener reads two values from the global config tree:

| Key | Default | Env var | Notes |
|---|---|---|---|
| `app.hostname` | `0.0.0.0` | `APP_HOSTNAME` | The interface the server binds to. `0.0.0.0` listens on every available interface — the right default for containers and most production deployments. |
| `app.port` | `80` | `APP_PORT` | The TCP port the server listens on. Port 80 is privileged on Linux — for local development, use a high port (`3000`, `8000`, etc.) via `.env` or your shell. |

Both are declared in your app's `env.schema.ts` (created by `voltis create`) and read by `config/app.ts` via the `env()` helper. The standard scaffolding looks like this:

```typescript
// env.schema.ts (excerpt)
APP_HOSTNAME: { type: 'string', default: '0.0.0.0' },
APP_PORT:     { type: 'number', default: 80 },
```

```typescript
// config/app.ts (excerpt)
export const appConfig = {
    hostname: env<string>('APP_HOSTNAME', '0.0.0.0'),
    port: env<number>('APP_PORT', 80),
    // ...
};
```

Override per environment by setting the env vars in your `.env`, your shell, or your orchestrator's environment configuration:

```bash
# .env.production
APP_HOSTNAME=0.0.0.0
APP_PORT=3000
```

Inside Voltis code, read the resolved values via `config()`:

```typescript
const hostname = config<string>('app.hostname');
const port = config<number>('app.port');
```

You will rarely need to read these directly — the framework picks them up during `app.boot()` to wire the listener, and userland code should not need to touch them again at runtime.

## Reading the bound address

After `app.run()` binds the listener, the address it bound to is available on the `Application`:

| Accessor | Returns |
|---|---|
| `app.serverPort` | The port the listener bound to — the OS-assigned port when `app.port` is `0`. |
| `app.serverUrl` | The full bound URL, e.g. `http://127.0.0.1:3000/`. |

Both throw if read before `app.run()` has bound the listener — there is no address until then. Setting `app.port` to `0` asks the OS for a free ephemeral port (handy in tests and dynamic environments); `serverPort` / `serverUrl` are then how you discover the port that was actually assigned.

## Request body size ceiling

The listener also receives a hard cap on request-body size, derived from your app's [request size limits](../core-concepts/http/request-size-limits.md):

> ceiling = max(`http.maxBodySize`, the largest route `.maxBodySize(...)` override)

The ceiling is computed once at start and forwarded to Bun's `maxRequestBodySize`, so a generous upload route is admissible at the transport while the kernel still enforces each route's own effective limit per request. A body beyond the ceiling is rejected by Bun itself with a terse `413` before the framework runs; everything between a route's effective limit and the ceiling receives the framework's negotiated `413` instead. The cap is configured in `config/http.ts` (env var `HTTP_MAX_BODY_SIZE`), not under `app.*`.

## Today's deployment model

Voltis ships a **single-process HTTP runtime** per `Application` instance. One `app.run()` call opens one Bun HTTP listener on the configured hostname and port.

Cluster, multi-process, and load-balanced models are planned for the post-v1 release cycle. They will be **additive** — your `app.*` config keys, your kernel definitions, and your userland code will not need to change to adopt them. The current single-process model is best understood as the simplest end of the eventual deployment spectrum, not as a long-term contract.

WebSocket support is also planned for a later release and will live alongside the HTTP runtime under this section of the docs.

---

## Related

- [Kernels — Exception handler resolution](../system/kernels.md#exception-handler-resolution) — what runs between "a request arrives at the listener" and "a response is written back".
- [Graceful shutdown](../system/shutdown.md) — `app.shutdown()` (and `SIGTERM` / `SIGINT`) stop the listener, gracefully draining in-flight requests before the process exits.
- [Config and env in production](../deployment/config-and-env-in-production.md) — how `APP_HOSTNAME` and `APP_PORT` are read in production builds.
- [Request size limits](../core-concepts/http/request-size-limits.md) — the `http.maxBodySize` cap and per-route overrides behind the transport ceiling above.
- [Trusted proxies and forwarded headers](../core-concepts/http/trusted-proxies.md) — running this server behind a reverse proxy or load balancer: resolving the real client IP and honouring `X-Forwarded-*` only from proxies you trust.
- [Request lifecycle](../architecture/request-lifecycle.md) — what happens between the listener accepting a request and writing the response.
- [Application boot](../system/application-boot.md) — `app.run()` binds this listener at the end of boot.
