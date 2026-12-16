# Validation

Voltis ships a first-party validation module designed around three principles:

- **Schema-first** — you declare the shape of valid input as data, not as imperative checks scattered through controllers.
- **Fully type-inferred** — every schema produces a TypeScript output type automatically, so your controller receives a typed payload with zero casts.
- **Chainable and async by default** — every field's rules read like a fluent sentence, every entry point returns a `Promise`, and async rules (DNS lookups, the database `.unique()` and `.exists()` checks, etc.) compose cleanly into the same pipeline.

It is designed for the common modern shape: a Form Request class describes the schema and any overrides, the controller calls `await context.request.validate(MyRequest)`, and the framework either hands the controller a typed validated payload or throws a `ValidationException` that the HTTP layer renders as a 422 response automatically.

---

## At a glance

- Define a schema as data: `v.schema({ email: v.string().required().email() })`.
- Drop a schema inside a `RequestValidation` subclass for HTTP form-request validation.
- Or call `v.validate(data, schema)` / `v.validateWithoutThrow(data, schema)` directly for ad-hoc use.
- Every entry point is async. Userland always `await`s.
- Errors land in a structured `ErrorBag` with flat (`all()`) and nested (`nested()`) views — the flat shape is what the framework's `ValidationException` carries to the 422 response.
- Cross-field constraints are first-class via `v.ref('path')` for comparison rules. `.refine(...)` is reserved for whole-shape predicates that can't be expressed as a single comparison.
- Database rules check a value against a column of a `table()` declaration: `v.string().unique(users.email)` and `v.number().exists(teams.id)`, typed by the column itself.
- Custom rules are class-based and resolved through the DI container so they can constructor-inject services (the database connection, a read model of the app's own, and the like).

---

## A quick tour

```typescript
// modules/Users/Interface/Requests/CreateUserRequest.ts
import { RequestValidation, v } from 'voltis/validation';

export class CreateUserRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            email:                v.string().required().email(),
            password:             v.string().required().min(12),
            passwordConfirmation: v.string().required().equalTo(v.ref('password')),
            role:                 v.enum(['admin', 'user'] as const).default('user'),
            tags:                 v.array(v.string().required().min(2)).optional().max(10).unique(),
        });
    }

    public override messages(): Record<string, string>
    {
        return {
            'passwordConfirmation.equalTo': 'Password confirmation does not match.',
        };
    }
}
```

In a controller:

```typescript
// Illustrative — modules/Users/Interface/Controllers/AdminUsersController.ts, where role and tags are columns of your own users table
import { Auth } from 'voltis/auth';
import { Context, Controller, HttpResponse, HttpStatus, bindController } from 'voltis/http';
import { CreateUserRequest } from '@modules/Users/Interface/Requests/CreateUserRequest';

export class AdminUsersControllerDefinition extends Controller
{
    public async store(context: Context): Promise<HttpResponse>
    {
        // `data` is typed as { email, password, passwordConfirmation, role, tags? }
        // automatically — no casts, no schemas duplicated in TypeScript.
        const data = await context.request.validate(CreateUserRequest);

        // Each field passed by name: the confirmation was only checked.
        const user = await Auth.createUser({ email: data.email, password: data.password, role: data.role, tags: data.tags ?? [] });

        return context.response.json({ id: user.id }, HttpStatus.CREATED);
    }
}

export const AdminUsersController = bindController(AdminUsersControllerDefinition);
```

On a valid payload, `data` holds the checked fields, and the controller passes `Auth.createUser()` each one by name ([Creating and deleting users](../auth/creating-and-deleting-users.md)).

Response on an invalid payload (422 Unprocessable Entity), for a request that wants JSON; any other request gets an HTML error page listing the same fields and messages ([Negotiated rendering](../core-concepts/exception-handling.md#negotiated-rendering-json-vs-html)):

```json
{
    "code": "validation_failed",
    "message": "422 The given data was invalid.",
    "errors": {
        "email":           ["The email field is required."],
        "passwordConfirmation": ["Password confirmation does not match."],
        "tags.2":          ["Must be at least 2 characters."]
    }
}
```

The 422 shape is produced by the framework's `DefaultExceptionHandler` — you do not write any rendering code.

---

## The `v` namespace

`v` is the userland entry point. Every field type and every top-level helper hangs off it.

```typescript
import { v } from 'voltis/validation';
```

| Member              | Returns                          | Notes                                                |
|---------------------|----------------------------------|------------------------------------------------------|
| `v.string(options?)` | `StringField`                   | See [Schemas and fields](./schemas-and-fields.md). `options.maxBytes` replaces the [string ceiling](./schemas-and-fields.md#framework-level-string-ceiling) with a byte limit, and `options.allowNulCharacter` lets a [NUL character](./schemas-and-fields.md#vstring-allownulcharacter--a-nul-character) through. |
| `v.number()`        | `NumberField`                    |                                                      |
| `v.boolean()`       | `BooleanField`                   |                                                      |
| `v.array(item)`     | `ArrayField`                     | `item` can be a field validator OR a plain shape object (auto-wrapped in `v.schema()`). |
| `v.enum(values)`    | `EnumField`                      | Pass `as const` for literal-union narrowing.         |
| `v.instant()`       | `InstantField`                   | Strict ISO 8601 instant with offset. Returns an `Instant`. See [DateTime validation](../datetime/validation.md). |
| `v.localDate()`     | `LocalDateField`                 | Strict `yyyy-MM-dd`. Returns a `LocalDate`.          |
| `v.localTime()`     | `LocalTimeField`                 | Strict `HH:mm:ss[.SSS]`. Returns a `LocalTime`.      |
| `v.localDateTime()` | `LocalDateTimeField`             | Strict `yyyy-MM-ddTHH:mm:ss[.SSS]`, no offset. Returns a `LocalDateTime`. |
| `v.zonedDateTime()` | `ZonedDateTimeField`             | ISO 8601 with offset, `[Zone]` suffix optional. Returns a `ZonedDateTime`. |
| `v.duration()`      | `DurationField`                  | ISO 8601 duration (`P1DT2H` etc.). Returns a `Duration`. |
| `v.password()`      | `PasswordField`                  | String field plus composition checks.                |
| `v.file()`          | `FileField` *(not supported yet)* | Not supported yet: calling it throws `FileFieldNotSupportedError`. File-upload validation is planned. See [Schemas and fields — file and phone](./schemas-and-fields.md#file-and-phone--coming-soon). |
| `v.phone()`         | `PhoneField` *(not supported yet)* | Not supported yet: calling it throws `PhoneFieldNotSupportedError`. Phone-number validation is planned. See [Schemas and fields — file and phone](./schemas-and-fields.md#file-and-phone--coming-soon). |
| `v.schema(shape)`   | `SchemaValidator`                | Composes fields into a schema (which is itself a field). |
| `v.ref(path)`       | `FieldReference`                 | Cross-field reference. See [Cross-field constraints](./cross-field.md). |
| `v.validate(data, schema)`     | `Promise<TypedData>`  | Throws `ValidationException` (channel-agnostic) on failure. |
| `v.validateWithoutThrow(data, schema)` | `Promise<ValidationResult>` | Non-throwing; returns a discriminated union.   |
| `v.extend(name, RuleClass)`    | `void`                | Register a named custom rule on the global registry. |

`ValidationException` itself is also re-exported from `voltis/validation` for handler classes and `instanceof` checks:

```typescript
import { ValidationException } from 'voltis/validation';
```

It lives in the Validation module — not in `voltis/http` — so non-HTTP code, such as a CLI command, can throw and catch it without dragging in HTTP semantics. The HTTP layer's `DefaultExceptionHandler` translates it to a 422 response at the boundary, and the console's default handler to its per-field errors and exit code `2` ([Console exception handling](../console/exception-handling.md#the-default-handler)).

---

## Where to next

- **[Form Requests](./form-requests.md)** — the `RequestValidation` pattern, `schema()` / `messages()` / `attributes()` / `prepare()` overrides, the controller integration, and `InputMatchesRequest`, which holds a browser's input type to a request.
- **[Schemas and fields](./schemas-and-fields.md)** — every field type, `.required()` / `.optional()` / `.nullable()` / `.default()` semantics, nested schemas, and arrays of objects.
- **[Rules reference](./rules.md)** — the complete list of every rule on every field type with default messages and async-or-not.
- **[Database rules](./database-rules.md)** — `.unique()` and `.exists()` against a column of a `table()` declaration: options, the value check, and the duplicate-key race.
- **[Cross-field constraints](./cross-field.md)** — `v.ref(...)`, `.when(...)`, and `.refine(...)` (last-resort escape hatch).
- **[Messages and errors](./messages-and-errors.md)** — custom messages, placeholder substitution, the `ErrorBag`, and bail mechanics.
- **[Custom rules](./custom-rules.md)** — defining rule classes, registering them, and DI-injected dependencies.

---

## Design notes

### Async by default

Every entry point returns a `Promise`. Sync rules just don't `await` anything internally, so the runtime overhead is negligible — but the single async API means an `email({ dns: true })` rule, a database `.unique()` check, and a sync `.min(5)` all compose into the same pipeline with no API split.

### `RequestValidation` vs `v.validate()`

Use `RequestValidation` for HTTP form requests — the `messages()` / `attributes()` / `prepare()` overrides exist precisely for that flow, and `request.validate(MyRequest)` returns a fully typed payload with the framework's exception handler chain catching failures and rendering 422 automatically.

Use `v.validate(data, schema)` / `v.validateWithoutThrow(data, schema)` for ad-hoc validation outside the HTTP layer (CLI commands, internal jobs, value-object factories, etc.).

### Translations and i18n

Validation messages are clean English by default and can be overridden with custom strings (per request, per chain method, or per rule). A first-party i18n layer is on the roadmap but not yet prioritised — it'll be added once there's demand for it. Until then, messages are plain strings and you can do locale switching yourself inside `RequestValidation.messages()` if you need it.

### No decorators

Voltis does not provide a `@ValidatesWith(MyRequest)` decorator for controllers. The `await context.request.validate(MyRequest)` call site is the single supported binding mechanism. This keeps the validation flow visible at the call site and avoids hidden control flow.
