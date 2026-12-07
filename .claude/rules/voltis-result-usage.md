# Result usage

Voltis exposes a `Result<OkType, ErrorType>` type at `voltis/utilities` for functions where failure is part of the API surface. This rule defines when to reach for it and — more importantly — when not to.

## Mental model

`Result` is an opt-in, per-call-site return type. It does **not** replace the exception system; both coexist.

- **Exceptions** remain the framework's primary error transport: unwinding, prototype-chain handler dispatch, `report() + render()`, single-log-entry semantics. This is the cross-cutting infrastructure.
- **`Result`** sits at the *signature* of an individual function. It is a typed contract that says *"failure is part of my normal API surface — confront it."*

The two are interoperable by design: `Result.error` always holds a typed `Error` subclass (a domain/app `Exception` or a module-level library error — see Hard rule 1), and `result.unwrap()` re-throws it into the existing handler dispatch unchanged.

## When to return `Result`

Use `Result` when failure is a **normal outcome** the caller should reasonably expect to handle inline:

- Config lookups (`tryGet` — the canonical demo)
- Parsers (URL, JSON, custom DSLs, anything where invalid input is expected)
- Validators (where the caller may want to branch rather than throw)
- A finder of your own whose "not found" carries a typed failure the caller branches on (an account that is missing, or suspended). The framework's repository finders do not return `Result`: `find()` returns the object or `null`, since strict TypeScript already forces the null check and absence carries no payload, and `findOrFail()` throws — the error its `notFound` option returns, if the call passes one, else the repository's overridden `notFoundError()`, else `EntityNotFoundError`, which the default HTTP handler answers with a 404
- Optional resolutions where the absence of a value is meaningful

## When to throw

Keep throwing for everything else:

- Business rule violations (`InsufficientStockException`, `InvariantViolatedException`)
- Infrastructure failures (network down, DB connection refused, disk full)
- Programmer errors (invalid arguments to internal APIs, illegal state)
- Anywhere the framework's exception handlers should take over (`HttpExceptionHandler` rendering, `report()` logging)
- Anywhere a caller cannot meaningfully recover inline

If failure is uncommon, unrecoverable, or only meaningful at the framework boundary, **throw**. `Result` is for the cases where the failure is genuinely part of the function's normal vocabulary.

## Hard rules

1. **`Result.error` must hold a typed `Error` subclass — never a string, a plain `Error`, or a custom result code.** Pick the base by the *nature of the failure*, not by reflex:

    | Failure category | Base class | Examples |
    | --- | --- | --- |
    | Business rule violation (a *domain invariant* was broken) | extend `DomainException` | `InsufficientStockException`, `InvariantViolatedException` |
    | Application-layer coordination failure (a command/query/orchestration step couldn't proceed) | extend `AppException` | `InvitationAlreadyAcceptedException`, `PaymentDeclinedException` |
    | A framework refusal answered as a failed check of one field (the input was well-formed, but what it names cannot be accepted) | extend `ValidationException` | `EmailTakenException`, `InvalidCredentialsException`, `IncorrectPasswordException` (from `voltis/auth`) |
    | Library / framework / mechanism failure (a parser, validator, lookup, or framework primitive couldn't do its mechanical job) | extend `Error` directly via a module-level base | `ConfigKeyMissingError`, `ValidationException`, `DateTimeError` |

    **The third row is the one most likely to be missed.** Parse failures, missing config keys, invalid input shapes, malformed strings, an identifier the mechanism itself does not recognise (a time zone name `InvalidZoneError` refuses) — these are not "business errors" and **must not** be forced into `DomainException` / `AppException`. A record the caller asked for that does not exist (a post, an account) is not a mechanism failure: the lookup worked, so its error is an application outcome and extends `AppException`. Each framework/library module should expose its own module-level base extending `Error` (e.g. `DateTimeError`, `ValidationException`) and define its specific errors as subclasses of that base.

    Every error class — regardless of category — needs:
    - `public static readonly displayName = "ClassName"` (minification safety)
    - `this.name = "ClassName"` set in the constructor
    - A meaningful message + optional `{ cause }` constructor parameter

    Handler dispatch (`{ exceptions: [SomeError], handler: ... }`) walks the prototype chain regardless of the root — `Error`, `DomainException`, and `AppException` are all dispatched identically. The choice of base is about **semantic honesty**, not capability.

2. **Do not retrofit existing throw sites.** `Result` is additive. If a method currently throws and works correctly, leave it. Apply `Result` only to new code or new methods — never as a sweeping refactor.

3. **`Result` is a boundary tool, not a transport type.** Do not let it cross interface boundaries that already have failure conventions. Controllers should return `HttpResponse`, not `Result<HttpResponse, …>`. Route handlers should throw or return a response. The framework's exception system is the cross-layer transport.

4. **No reflexive `.unwrap()`.** If you find yourself calling `.unwrap()` on every result without inspecting `.ok` first, the function should have thrown — change its signature to throw rather than papering over it with `Result`.

5. **`Result` is a value type. Never register it with the DI container.** No `FrameworkModule` entry, no `container.bind`. It is a plain class users construct via the static factories.

## Examples

### Good: a config lookup

```ts
import { Result } from "voltis/utilities";
import { ConfigKeyMissingError } from "voltis/config";

class ConfigRepository
{
    public tryGet<ValueType = unknown>(key: string): Result<ValueType, ConfigKeyMissingError>
    {
        if (!this.has(key))
        {
            return Result.error(new ConfigKeyMissingError(key));
        }

        return Result.ok(this.get<ValueType>(key) as ValueType);
    }
}
```

Caller branches inline:

```ts
const result = config.tryGet<number>("app.port");

if (result.ok)
{
    server.listen(result.value);
}
else
{
    log.warn(`config.app.port missing — defaulting to 80`);
    server.listen(80);
}
```

### Bad: a controller returning `Result`

```ts
// ❌ Don't do this.
async show(context: Context): Promise<Result<HttpResponse, NotFoundException>>
{
    const user = await this.users.find(context.request.params.id);

    if (!user)
    {
        return Result.error(new NotFoundException(context.request.params.id));
    }

    return Result.ok(context.response.json(user));
}
```

The framework's `HttpExceptionHandler` already renders `NotFoundException` to a 404. Throwing is shorter, integrates with `report()` logging, and lets the handler dispatch do its job. The `Result` here forces the kernel to unwrap, defeating the purpose.

### Good: re-using the existing exception type

```ts
import { Result } from "voltis/utilities";
import { ConfigKeyMissingError } from "voltis/config";

const result: Result<number, ConfigKeyMissingError> = config.tryGet("app.port");
```

Same exception `getOrFail` would have thrown — one taxonomy.

### Bad: inventing a parallel error class

```ts
// ❌ Don't define a custom "ResultError" hierarchy alongside Exception.
class ConfigResultError { /* ... */ }
const result: Result<number, ConfigResultError> = config.tryGet("app.port");
```

This forks the error taxonomy. Existing handlers, `report()` logging, and `instanceof` catch-alls stop working. Always reach for an existing typed error class, or define a new one in the right category per Hard rule 1 — `DomainException` for business rules, `AppException` for app coordination failures, or a module-level `Error` subclass for library/mechanism failures.

## Minification safety

`Result`, `OkResult`, and `ErrorResult` have no `.name`-based dispatch, no runtime registry, and no class-name reflection. They are minification-safe by default — no special discipline is required when using them. See `packages/voltis-framework/docs/deployment/production-builds.md` for the broader minification rules that apply across the framework.

## Bridging back to exceptions

`Result` is opt-in but not isolating. The bridge is `unwrap()`:

```ts
const port = config.tryGet<number>("app.port").unwrap();
// If the key was missing, this throws ConfigKeyMissingError —
// same as calling getOrFail directly.
```

A caller that doesn't want `Result` semantics can collapse back into the exception path on a single line. The held exception flows through the existing handler dispatch unchanged.

Do not abuse this. If every caller of a `Result`-returning function immediately calls `.unwrap()`, the function should have thrown.
