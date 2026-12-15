# Result

`Result<OkType, ErrorType>` is a Rust-inspired typed return value for functions where failure is part of the API surface. It is an **opt-in, additive primitive** — it does not replace the framework's exception system, it complements it.

The headline rule:

> **`Result` complements exceptions. It does not replace them.**

Throwing remains the right answer for business rule violations, infrastructure failures, and anything you want the framework's exception handlers to render. `Result` is for the smaller, narrower case: a function where "not found", "missing", or "invalid" is a normal outcome the caller should be confronted with at compile time.

---

## When to use `Result`

Reach for `Result` when failure is a **normal outcome** the caller should reasonably expect to handle inline:

- Config lookups (the canonical demo — `ConfigRepository.tryGet`)
- Parsers (URLs, JSON, custom DSLs)
- Validators when the caller may want to branch rather than throw
- Finders of your own whose "not found" carries a typed failure the caller branches on (an account that is missing, or suspended). The framework's [repository finders](../database/orm/table-repositories.md) do not return `Result`: `find()` returns `T | null`, since absence carries no payload and strict TypeScript already forces the null check, and `findOrFail()` throws — the error the call's `notFound` option builds, else the repository's `notFoundError()`, which builds `EntityNotFoundError` unless the repository overrides it
- Optional resolutions where the absence of a value is meaningful

In each case, failure is not exceptional — it is part of the function's vocabulary.

---

## When NOT to use `Result`

Keep throwing for everything else. Specifically:

- **Business rule violations** — `throw new InsufficientStockException(...)`. The framework's `DomainException` handler chain is designed for this.
- **Infrastructure failures** — network down, DB connection refused, disk full. Let the exception unwind.
- **Programmer errors** — invalid arguments to internal APIs, illegal state. Throw and crash loudly.
- **Anywhere the framework's exception handlers should render the failure** — `HttpExceptionHandler`, `ControllerExceptionHandler`, etc.
- **Anywhere a caller cannot reasonably recover inline** — if every caller would just rethrow or 500, the function should have thrown directly.

`Result` is **not a transport type**. It belongs at the *signature* of an individual function — never as the return shape of a controller, a route handler, or any framework boundary that already has a failure convention.

---

## Basic usage

Import from `voltis/utilities`:

```typescript
import { Result } from "voltis/utilities";
```

Construct via the static factories:

```typescript
const success = Result.ok("payload");
const failure = Result.error(new ConfigKeyMissingError("app.port"));
```

Branch via the `ok` property:

```typescript
// Illustrative — configRepository is the injected ConfigRepository, and server stands in for your own code
const result = configRepository.tryGet<number>("app.port");

if (result.ok)
{
    server.listen(result.value);      // result.value is `number` here
}
else
{
    log().warn(result.error.message); // result.error is `ConfigKeyMissingError` here
}
```

Or via the `isOk()` / `isError()` type predicates — equivalent narrowing, chainable form:

```typescript
if (result.isOk())
{
    server.listen(result.value);
}
```

Both forms narrow `result.value` and `result.error` to their concrete types. Pick whichever reads better at each call site.

---

## Working with values

### `unwrap()`

Returns the held value, or **re-throws** the held exception. The bridge back into the framework's exception system.

```typescript
const port: number = configRepository.tryGet<number>("app.port").unwrap();
// If the key was missing, this throws ConfigKeyMissingError —
// exactly as if you had called getOrFail directly.
```

> Treat `.unwrap()` with care. If you find yourself calling it reflexively on every result, the function should have thrown. See [`unwrap()` discipline](#unwrap-discipline) below.

### `unwrapOr(fallback)`

Returns the held value on ok, or the fallback on error. The fallback is **always evaluated** (passed as a value, not a thunk).

```typescript
const port = configRepository.tryGet<number>("app.port").unwrapOr(80);
```

### `unwrapOrElse(recover)`

Returns the held value on ok, or invokes the recover function with the held error on error. Useful when the fallback depends on the error or is expensive to compute.

```typescript
const port = configRepository.tryGet<number>("app.port").unwrapOrElse((error) => {
    log().warn(`config.app.port missing: ${error.message}`);
    return 80;
});
```

### `map(transform)`

Transforms the held value on ok. No-op on error (the original error flows through).

```typescript
const portString = configRepository
    .tryGet<number>("app.port")
    .map((port) => `:${port}`);
```

### `mapError(transform)`

Transforms the held error on error. No-op on ok.

```typescript
const result = configRepository
    .tryGet<number>("app.port")
    .mapError((error) => new BootConfigError(error));
```

### `match(handlers)`

Pattern-match style: exactly one handler runs, depending on the variant.

```typescript
const message = configRepository.tryGet<number>("app.port").match({
    ok: (port) => `Server will listen on :${port}`,
    error: (error) => `Cannot start server: ${error.message}`,
});
```

---

## The Exception invariant

**`Result.error` must always hold a typed `Error` subclass** — never a string, a plain `Error`, or a custom result code. That is what keeps `Result` interoperable with the exception system: `unwrap()` re-throws the held error into the normal handler dispatch unchanged, and `instanceof` checks keep working.

*Which* subclass you reach for is decided by the **nature of the failure**, not by reflex. There are three categories:

| Failure category | Extend… | Examples |
|---|---|---|
| **Business rule violation** — a domain invariant was broken | `DomainException` | `InsufficientStockException`, `InvariantViolatedException` |
| **Application coordination failure** — a command / query / orchestration step couldn't proceed | `AppException` | `UserAlreadyRegisteredException`, `PaymentDeclinedException` |
| **Library / framework / mechanism failure** — a parser, validator, lookup, or framework primitive couldn't do its mechanical job | a module-level base that extends `Error` directly | `ConfigKeyMissingError`, `ValidationException`, `DateTimeError`, `EncryptionError`, `DomainModelError` |

The **third row is the one most often missed** — and it is the one most `Result`-returning functions actually need, since config lookups, parsers, and validators are mechanism failures by nature. Parse failures, missing config keys, malformed input, an identifier the mechanism itself does not recognise (a time zone name `InvalidZoneError` refuses): these are *not* business errors, and forcing them into `DomainException` / `AppException` is a category error. A record the caller asked for that does not exist — a post, an account — is different: the mechanism did its job, and the outcome belongs to the application, so its error extends `AppException`, as in the finder below. Each framework module exposes its own base extending `Error` (e.g. `EncryptionError`, `DateTimeError`) and defines its specific failures as subclasses. This is a first-class, correct choice — not a fallback. The canonical demo below is exactly this case: `ConfigRepository.tryGet` holds a `ConfigKeyMissingError`, a module-level `Error` subclass.

`DomainException`, `AppException`, and every module-level base all extend `Error`, and handler dispatch (`{ exceptions: [SomeError], handler }`) walks the prototype chain, so all three dispatch identically. The choice of base is about **semantic honesty**, not capability.

### Good

A finder of your own that tells the caller *why* there is nothing to edit — the post never existed, or it was removed — holds one of two application exceptions. The Blog's `PostRepository`, from [Table repositories](../database/orm/table-repositories.md), gains the finder; its `posts` table declares the `softDeletes` option, so `withTrashed()` reads removed posts too:

```typescript
// modules/Blog/Application/Exceptions/PostRemovedException.ts
import { AppException } from 'voltis/exceptions';

export class PostRemovedException extends AppException
{
    public static override readonly displayName: string = 'PostRemovedException';

    public readonly postId: number;

    public constructor(postId: number, options?: { cause?: unknown })
    {
        super(`Post ${postId} has been removed.`, options);
        this.name = 'PostRemovedException';
        this.postId = postId;
    }
}
```

```typescript
// Illustrative — a finder of PostRepository's own; PostNotFoundException is shaped like PostRemovedException
import type { MutableRow } from 'voltis/database';
import { Result } from 'voltis/utilities';

public async tryFindForEditing(id: number): Promise<Result<MutableRow<typeof posts>, PostNotFoundException | PostRemovedException>>
{
    const post = await this.withTrashed().find(id);

    if (post === null)
    {
        return Result.error(new PostNotFoundException(id));
    }

    if (post.deletedAt !== null)
    {
        return Result.error(new PostRemovedException(id));
    }

    return Result.ok(post);
}
```

The caller branches on the outcome — a 404 for a post that never existed, an offer to restore one that was removed. The held errors are `AppException` descendants, so:

- `result.unwrap()` re-throws an exception the framework's handlers already understand.
- Catch-all registrations (`{ exceptions: [AppException], handler: AuditHandler }`) keep working.
- The error participates in the same `report()` / `render()` flow as every other exception.

### Bad

```typescript
// ❌ Don't define a parallel error hierarchy alongside Exception.
class PostResultError
{
    public constructor(public readonly reason: string) {}
}

// ❌ Don't put plain strings or codes in the error slot.
const result: Result<MutableRow<typeof posts>, "not-found" | "removed"> = ...;
```

These fork the error taxonomy. The framework's handler dispatch, `report()` logging, and `instanceof` catch-alls such as `{ exceptions: [AppException] }` all stop working for these failures.

The `Result` type constrains the error slot to `Error` rather than to `DomainException` precisely because the three categories above all extend `Error`, not a single shared base — a module-level error like `ConfigKeyMissingError` is not a `DomainException` descendant. What to avoid is the **un-typed** slot: a string, a code, or a bare `Error` with no specific subclass. (`extends Error` also leaves room to wrap a third-party library's plain `Error` during gradual adoption — but in code you write, always reach for the right typed subclass from the table above.)

---

## `unwrap()` discipline

`unwrap()` is the bridge back into the throw path. It is powerful and dangerous — used carelessly, it turns `Result` into a wordy `throw`.

**The rule of thumb:** if you find yourself calling `.unwrap()` immediately on every result of a function, the function should have thrown. Change its signature rather than papering over it with `Result`.

```typescript
// ❌ Defeats the point of Result.
const port = configRepository.tryGet<number>("app.port").unwrap();
const host = configRepository.tryGet<string>("app.host").unwrap();
const name = configRepository.tryGet<string>("app.name").unwrap();
```

If you really need all three to exist or fail, use `getOrFail` — it is shorter and clearer:

```typescript
// ✅ Throwing API for "must exist" reads.
const port = configRepository.getOrFail<number>("app.port");
const host = configRepository.getOrFail<string>("app.host");
const name = configRepository.getOrFail<string>("app.name");
```

`Result` earns its keep when you actually branch on the outcome.

---

## Demo: `ConfigRepository.tryGet`

The canonical demonstration of `Result` in the framework. `ConfigRepository` has three lookup methods:

| Method | Returns | Behaviour on miss |
|---|---|---|
| `get(key, defaultValue?)` | `T \| undefined` (or the default) | Silent — returns the default |
| `getOrFail(key)` | `T` | Throws `ConfigKeyMissingError` |
| `tryGet(key)` | `Result<T, ConfigKeyMissingError>` | Returns `Result.error(new ConfigKeyMissingError(key))` |

The three coexist. Pick the one that matches the call site:

```typescript
// Silent default — fine when "missing" is just "use the default".
const port = configRepository.get<number>("app.port", 80);

// Throwing — fine when missing means we should not be running at all.
const databaseUrl = configRepository.getOrFail<string>("database.url");

// Result — fine when the caller wants to branch and reach for an alternative.
const cachePathResult = configRepository.tryGet<string>("cache.path");

if (cachePathResult.ok)
{
    enableCache(cachePathResult.value);
}
else
{
    log().warn(`cache.path not set — caching disabled`);
}
```

The key invariant: **`tryGet` returns the same exception class `getOrFail` would have thrown** (`ConfigKeyMissingError`). Calling `.unwrap()` on the result reproduces `getOrFail` exactly. One error taxonomy, three delivery mechanisms.

---

## Common patterns

### Chaining transformations

`map`, `mapError`, and `unwrapOr` chain cleanly. The whole pipeline short-circuits on error.

```typescript
const portLabel = configRepository
    .tryGet<number>("app.port")
    .map((port) => port + 1)
    .map((port) => `:${port}`)
    .unwrapOr(":80");
```

### Match-style branching

Use `match` when both branches compute a single value of the same shape and you want to express that as one expression rather than an `if` / `else` ladder:

```typescript
const portMessage = configRepository.tryGet<number>("app.port").match({
    ok: (port) => `Listening on :${port}`,
    error: (error) => `Port not configured (${error.message}) — defaulting to :80`,
});

log().info(portMessage);
```

### Propagating errors through a layer

`mapError` lets you rewrap an inner error in an outer Exception class without losing the original — JavaScript's `{ cause }` option preserves the stack chain:

```typescript
// Illustrative — inside an action of PostController, which takes PostRepository as posts; PostEditRefusedException is an AppException of your own
const found = await this.posts.tryFindForEditing(id);
const result = found.mapError((cause) => new PostEditRefusedException(`Post ${id} cannot be edited.`, { cause }));
```

---

## What `Result` is not

- **Not a replacement for exceptions.** Throw for unexpected, return `Result` for expected. The two coexist.
- **Not a transport type.** Do not return `Result<HttpResponse, …>` from a controller. Let the framework's exception handlers render the response.
- **Not an `Option<T>` substitute.** TypeScript already handles nullability via `T | null`, optional chaining (`?.`), and nullish coalescing (`??`). Voltis does not ship an `Option` type because the language already covers it.
- **Not a service.** `Result` is a value type. It is constructed via `Result.ok(...)` / `Result.error(...)` and never registered with the DI container.

---

## Related

- [Exceptions](../core-concepts/exceptions.md) — the framework's primary error handling mechanism, which `Result` complements.
- [Domain and Application Exceptions](../core-concepts/domain-exceptions.md) — the `DomainException` / `AppException` bases for the first two failure categories; module-level `Error` subclasses (e.g. `ConfigKeyMissingError`) cover the third.
- [Table repositories](../database/orm/table-repositories.md) — the framework's own finders, which return no `Result`: `find()`'s `null`, and the error `findOrFail()` throws.
- [ByteSize](./byte-size.md) — another `voltis/utilities` primitive: IEC binary units to plain byte counts for size settings.
- [StringLeafWalker](./string-leaf-walker.md) — another `voltis/utilities` primitive: applies a per-leaf function to every string in a nested plain-object / array structure.
- [BracketKeyExpander](./bracket-key-expander.md) — another `voltis/utilities` primitive: expands flat bracket-notation keys (`user[name]`, `tags[]`) into nested objects / arrays.
- [PromiseSettlement](./promise-settlement.md) — another `voltis/utilities` primitive: bounded waiting on a promise, with an explicit choice of what a rejection means; `Result` types *what* an answer is, `PromiseSettlement` bounds *when* it arrives.
- [PrototypeSafeJson](./prototype-safe-json.md) — the sibling boundary guard: prototype-safe JSON parsing and sanitising (own `__proto__` / `constructor.prototype` keys rejected or stripped).
- [PlainDataCodec](./plain-data-codec.md) — the sibling boundary primitive: what counts as plain data on its way into a JSON store and back, the rules job payloads, queued events and session values share.
