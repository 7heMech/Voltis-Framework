# Form Requests

A Form Request is a class that describes the schema, custom messages, attribute names, and any pre-validation data shaping for a single HTTP endpoint. The controller calls `await context.request.validate(MyRequest)` to run it; the framework either hands back a typed validated payload or throws a `ValidationException` that the exception handler chain renders as a 422 response.

The class-based pattern keeps validation off the controller and makes the schema reusable, while the typed return makes the call site read like dependency injection rather than parsing.

---

## Where Form Requests live

By convention, request classes live alongside the controller they serve, inside the module's `Interface` layer:

```tree
modules/
  Calendar/
    Interface/
      Controllers/
        CalendarController.ts
      Requests/
        CreateEventRequest.ts
        UpdateEventRequest.ts
```

This mirrors the canonical structure in `packages/create-voltis/template/` and the example app — see [Module structure](../architecture/module-structure.md) for the broader layout.

---

## Basic shape

```typescript
// modules/Calendar/Interface/Requests/CreateEventRequest.ts
import { RequestValidation, v } from 'voltis/validation';

export class CreateEventRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            title:    v.string().required().min(2).max(255),
            location: v.string().optional().max(255),
            startsAt: v.localDate().required(),
            endsAt:   v.localDate().required().after(v.ref('startsAt')),
        });
    }
}
```

The only required override is `schema()`. Everything else is optional.

---

## Using it from a controller

```typescript
// Illustrative — CreateEventAction (a title and a LocalDateTime) and its CreateEventHandler, whose handle() returns the new event's id, are your own
import { LocalTime } from 'voltis/datetime';
import { Context, Controller, HttpResponse, HttpStatus, bindController } from 'voltis/http';
import { CreateEventAction } from '@modules/Calendar/Application/Actions/CreateEvent/CreateEventAction';
import { CreateEventHandler } from '@modules/Calendar/Application/Actions/CreateEvent/CreateEventHandler';
import { CreateEventRequest } from '@modules/Calendar/Interface/Requests/CreateEventRequest';

export class CalendarControllerDefinition extends Controller
{
    public constructor(private readonly createEvent: CreateEventHandler)
    {
        super();
    }

    public async store(context: Context): Promise<HttpResponse>
    {
        const data = await context.request.validate(CreateEventRequest);
        // data is typed as:
        //   { title: string;
        //     location?: string;
        //     startsAt: LocalDate;
        //     endsAt: LocalDate }

        // The event starts at the beginning of its first day.
        const date = data.startsAt.atTime(LocalTime.MIDNIGHT);
        const eventId = await this.createEvent.handle(new CreateEventAction(data.title, date));

        return context.response.json({ data: { id: eventId } }, HttpStatus.CREATED);
    }
}

export const CalendarController = bindController(CalendarControllerDefinition);
```

`v.localDate()` yields a [`LocalDate`](../datetime/type-model.md), not a JavaScript `Date`. The action answers with the new event's id; to send a loaded object back, shape it through a [resource](../core-concepts/http/resources.md) rather than passing an entity or a row straight to `json()`, which would send every field it holds.

`context.request.validate(...)`:

1. Instantiates the request class.
2. Takes a private, mutable snapshot of the parsed body — for a JSON body, a deep copy of the parse; for a form body, the bracket-expanded view coerced against your schema (see [Validating HTML form posts](#validating-html-form-posts)). An empty body becomes `{}`.
3. Runs `prepare()` over that snapshot (default: identity).
4. Runs the schema with the merged `messages()` / `attributes()` overrides.
5. Returns the typed validated payload, or throws `ValidationException`.

When `ValidationException` is thrown, the framework's `DefaultExceptionHandler` answers it with no rendering code in the controller: a 422 response with the field-keyed errors, or, for a form a browser submitted on a route with a session, [a redirect back to the form](../core-concepts/exception-handling.md#a-failed-form-validation-is-redirected-back) with the errors and input flashed.

**The payload holds only the fields the schema declares, at every depth.** A key the body carries and the schema does not declare — an `isAdmin` a client added, say, at the top level, in a nested schema or in an array's items — is left out of it, so the payload you pass on carries nothing the schema did not check. That is what keeps a controller clear of mass assignment: pass the payload, or name its fields, never the raw body. A [table repository](../database/orm/table-repositories.md)'s row writes only the columns its table declares, but a row built from unvalidated input sets any writable declared column the input names, so validate before input reaches a row.

---

## Validating HTML form posts

`request.validate(...)` accepts form bodies — `application/x-www-form-urlencoded` and `multipart/form-data` — exactly like JSON bodies. A plain HTML form posts to a validated endpoint with no adapter code:

```html
<form method="POST" action="/register">
    <input name="name">
    <input name="age" type="number">
    <input name="subscribed" type="checkbox">
</form>
```

```typescript
export class RegisterUserRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            name:       v.string().required().min(2),
            age:        v.number().integer().min(18),
            subscribed: v.boolean().optional(),
        });
    }
}

// POST  name=Ada&age=30&subscribed=on
const data = await context.request.validate(RegisterUserRequest);
// { name: "Ada", age: 30, subscribed: true }  — real types, not wire strings
```

### Schema-guided coercion

Form bodies are wire-level untyped — `age=30` arrives as the string `"30"` — while Voltis's `v.number()` / `v.boolean()` are deliberately strict. The bridge is **schema-guided coercion**: before the schema runs, the framework walks the parsed form body alongside your schema and converts exactly the string leaves whose field declares a number or boolean. It follows nested `v.schema(...)` fields and `v.array(...)` items to any depth, so [bracket-notation input](../core-concepts/http/input-expansion.md) (`user[age]=30`, `scores[]=1`) coerces inside its nested structure.

The rules, which match the per-field `body.as(...)` / `query.as(...)` coercion exactly:

- **Numbers** — a numeric string under a `v.number()` field becomes a number. `"abc"` and whitespace-only strings pass through unchanged so the field rejects them with its real error.
- **Booleans** — the closed token set `"true"` / `"1"` / `"yes"` / `"on"` → `true` and `"false"` / `"0"` / `"no"` / `"off"` → `false` (case-insensitive; `"on"` is what an HTML checkbox submits). Anything else passes through for the validator to reject.
- **Everything else is untouched.** String / enum / date fields already accept wire strings; multipart `File` parts are never coerced, and since there is no file field yet, a file is left out of the schema and read with `request.body.get()` (see [Schemas and fields — file and phone](./schemas-and-fields.md#file-and-phone--coming-soon)); values your schema doesn't declare pass through unchanged.

Coercion is **non-fixing** — it can never make invalid input pass, only remove the string-typing tax from valid input. And it is **form-only**: JSON bodies are never coerced, because JSON carries real types on the wire — a JSON string `"30"` for a number field stays a 422 type error.

### Form-post details worth knowing

- **Unchecked checkboxes are absent, not false.** Browsers omit the field entirely, so declare checkbox fields `v.boolean().optional()` (or give them a `.default(false)`), and treat `undefined` as unchecked.
- **Input transforms run first.** The kernel's [input transforms](../core-concepts/http/input-transforms.md) (e.g. `TrimStrings`, `ConvertEmptyStringsToNull`) apply before coercion and validation, so an empty form field reaches a `.nullable()` schema field as `null`.
- **`prepare()` receives the coerced body.** By the time your `prepare()` hook runs, form wire strings the schema types as numbers / booleans are already converted — no manual `Number(...)` plumbing.
- **The body only.** `request.validate(...)` validates the request body; query-string parameters are not merged in. Read those with [`query.as(...)`](../core-concepts/http/request.md#query-input).

---

## The `schema()` override

The only override every subclass must implement. Returns a `SchemaValidator` built with `v.schema(...)`.

```typescript
public override schema()
{
    return v.schema({
        // field declarations
    });
}
```

The inferred return type is what drives the typed payload at the call site. Declare it without an explicit return annotation so TypeScript can infer the narrow `SchemaValidator<{...}>` shape — adding `: SchemaValidator<any>` erases the inference and the controller will receive `any` instead of a typed payload.

The payload `request.validate()` returns holds only the fields the schema declares: any other key the client sends is left out, with no error. A field whose keys are not known in advance, such as a `metadata` object, is read from the request body and checked by hand; see [Keys the schema does not declare](./schemas-and-fields.md#keys-the-schema-does-not-declare) for how, and for what that check has to cover.

---

## The `messages()` override

Overrides the default English failure messages for specific `<fieldPath>.<ruleName>` combinations. Returns a flat record:

```typescript
public override messages(): Record<string, string>
{
    return {
        'title.required':           'Please provide a title for the event.',
        'endsAt.after':             'The :attribute must come after the start date.',
        'tags.*.min':               'Each tag must be at least :min characters long.',
        'attendees.*.email.email':  'Each attendee needs a valid email address.',
    };
}
```

Keys follow the convention `<fieldPath>.<ruleName>`:

- `<fieldPath>` is the dot-notation path to the field (matches what appears in the `ErrorBag`).
- `<ruleName>` is the rule's `name` property — e.g. `required`, `min`, `email`, `equalTo`, `null`, `type`.
- Wildcards (`*`) match array indices, so `tags.*.min` covers every `tags.0.min`, `tags.1.min`, etc.

Built-in field-level errors (presence / null / type) also accept custom messages under the same convention:

```typescript
'email.required': 'Email is required to sign up.',
'email.type':     'Email must be text.',
```

A field a form leaves empty arrives as `null` (the `ConvertEmptyStringsToNull` input transform), and for a field that must be sent that is worded with the `required` message, so `email.required` covers a missing field and an empty one alike. An `email.null` key, when you write one, is used for the `null` instead ([Rules reference → Built-in field-level errors](./rules.md#built-in-field-level-errors)).

See [Messages and errors](./messages-and-errors.md) for the full lookup order and the `:placeholder` substitution syntax.

---

## The `attributes()` override

Maps field paths to human-readable display names. Substituted into every `:attribute` token in messages — including built-in defaults like `"The :attribute field is required."`.

```typescript
public override attributes(): Record<string, string>
{
    return {
        startsAt: 'start date',
        endsAt:   'end date',
    };
}
```

Without this, the framework humanises the field path (`startsAt` → `starts at`). With it, the default required message renders as `"The start date field is required."` instead.

This affects:

- Every default message that contains `:attribute` (presence, null, type, every rule with `:attribute` in its template).
- Every custom message in `messages()` that uses `:attribute`.

If a message doesn't reference `:attribute`, the override has no effect on it.

---

## The `prepare()` override

Massages the raw request body before validation runs. Mirrors Laravel's `prepareForValidation()`. Common uses: lowercase email addresses, trim whitespace, parse JSON-encoded string fields, normalise enum casings.

```typescript
public override async prepare(rawData: unknown): Promise<unknown>
{
    const data = rawData as Record<string, unknown>;

    return {
        ...data,
        email: typeof data.email === 'string' ? data.email.toLowerCase().trim() : data.email,
        tags:  typeof data.tags  === 'string' ? data.tags.split(',').map(t => t.trim()) : data.tags,
    };
}
```

`prepare()` is `async`, so implementations can `await` work that needs IO — hitting a lookup table, parsing or coercing a particular shape, calling a standalone utility function:

```typescript
public override async prepare(rawData: unknown): Promise<unknown>
{
    const data = rawData as Record<string, unknown>;
    const slug = await generateUniqueSlugFromTitle(data.title);

    return { ...data, slug };
}
```

The return value replaces the raw body — the schema sees only the prepared form. `prepare()` receives a **mutable working copy** of the request body (the shared `request.body.*` / `request.json()` view stays immutable), so you may reshape it in place or return a fresh value — both work. For form bodies the copy arrives with [schema-guided coercion](#validating-html-form-posts) already applied, so a numeric wire string is already a number here. Keep transformations defensive (the raw body could be any JSON value) and prefer narrow type checks over assumptions.

`prepare()` runs before the schema, so type errors caught by `prepare()` will not surface as nice validation messages — return cleaned data, not validated data.

### Normalising data with the chain helper

The manual approach above is fine, but the `typeof` / `Array.isArray` plumbing grows fast — especially when you need to walk arrays of nested objects. `this.normalise(rawData)` returns a fluent builder that compresses the common cases down to a few chained calls:

```typescript
public override async prepare(rawData: unknown): Promise<unknown>
{
    return this.normalise(rawData)
        .trim('title', 'location', 'attendees.*.email')
        .toLowerCase('attendees.*.email');
}
```

The builder is **thenable** — returning it from an `async` method (or `await`-ing it) implicitly resolves the chain. You can also call `.toResult()` explicitly if you need the prepared data mid-method to feed into another step.

`normalise()` is purely optional. The hand-written prepare you saw above remains fully supported, and the two styles can be mixed inside the same override when the chain isn't expressive enough for a particular transform.

#### Wildcard paths

A `*` segment expands to every index of the array at that position, and only spans a single segment — `attendees.*.email` matches `attendees.0.email` but `attendees.*` does NOT match `attendees.0.email`. Wildcards can stack: `groups.*.members.*.name`. The behaviour matches the wildcard syntax already used by `messages()`.

#### Available methods

| Method | What it does |
|---|---|
| `.trim(...paths)` | Strip leading and trailing whitespace. No-op on non-strings. |
| `.collapseWhitespace(...paths)` | Collapse runs of whitespace (tabs, newlines, multiple spaces) into a single space. |
| `.toLowerCase(...paths)` | Lowercase the string (matches `String.prototype.toLowerCase`). No-op on non-strings. |
| `.toUpperCase(...paths)` | Uppercase the string (matches `String.prototype.toUpperCase`). No-op on non-strings. |
| `.split(path, separator)` | Split a string into an array; each piece is trimmed, empty pieces dropped. Separator may be a string or `RegExp`. |
| `.toNumber(...paths)` | Coerce numeric strings to numbers. Leaves unparseable strings and whitespace-only strings untouched so `v.number()` can produce a clean error. |
| `.toInteger(...paths)` | Like `.toNumber()` but the result is truncated with `Math.trunc`. Strings that don't fully parse (e.g. `"42abc"`) are left untouched so the schema can reject them with the original input in the message. |
| `.toBoolean(...paths)` | Conservative coercion: `"true"/"1"/"yes"/"on"` → `true`, `"false"/"0"/"no"/"off"/""` → `false` (case-insensitive). Anything else passes through. |
| `.toDate(...paths)` | Coerce strings to `Date` only when `new Date(value)` produces a valid date. |
| `.unique(path)` | Dedupe the array at `path` using `Set`-style identity equality. Intended for primitive arrays (tags, ids); for arrays of objects prefer the schema-side `v.array(...).unique()` — see note below. No-op on non-arrays. |
| `.default(path, value)` | Set `value` only when the current value is strictly `undefined` AND the parent object exists. Does not auto-create containers, does not overwrite `null`, `0`, `""`, or `false`. |
| `.set(path, value)` | Overwrite the value unconditionally. Auto-creates intermediate plain-object segments; never auto-creates arrays. |
| `.remove(...paths)` | Delete the key at each path. Silently no-ops on already-absent keys. |
| `.rename(fromPath, toPath)` | Move the value from one path to another. `toPath` follows `.set()` semantics. No wildcards. |
| `.transform(path, fn)` | Escape hatch. `fn` receives the current value, returns the replacement (async allowed). Skipped when the value is `undefined`. |

#### Choosing where to dedupe arrays

The framework exposes two array `unique()` helpers and they're deliberately not the same:

- **`normalise().unique(path)`** runs before validation, uses `Set` identity equality, and is intended for primitive arrays (tags, ids, CSV-split strings). It silently collapses duplicates so the schema sees a clean array.
- **`v.array(...).unique()`** on the schema chain handles **objects** properly — deep equality by default, plus `.unique(selector)` for projection (e.g. `.unique(attendee => attendee.email)`) and `.unique({ compare })` for a custom predicate. Crucially, it raises a `ValidationException` on duplicates instead of silently dropping them.

Prefer the schema-side helper for arrays of objects. Silently dropping an object you can't compare structurally hides which entry the client meant to keep — better to fail loudly with a real validation message and let the client resubmit.

Neither is the database rule of the same name. `.unique(column)` on a string or number field checks the value against a table column, so inside an array it checks each element against the table: `v.array(v.string().unique(users.email))`. The array's own `.unique()` compares the items with each other. Their messages are addressed apart — `emails.unique` for the array, `emails.*.unique` for its elements — see [Database rules — arrays](./database-rules.md#arrays).

#### Side-by-side comparison

The manual prepare from earlier:

```typescript
public override async prepare(rawData: unknown): Promise<unknown>
{
    const data = (rawData ?? {}) as Record<string, unknown>;

    return {
        ...data,
        title:    typeof data.title === 'string' ? data.title.trim() : data.title,
        location: typeof data.location === 'string' ? data.location.trim() : data.location,
        attendees: Array.isArray(data.attendees)
            ? data.attendees.map(attendee =>
            {
                if (attendee !== null && typeof attendee === 'object' && 'email' in attendee && typeof attendee.email === 'string')
                {
                    return { ...attendee, email: attendee.email.trim().toLowerCase() };
                }
                return attendee;
            })
            : data.attendees,
    };
}
```

The same logic via `normalise()`:

```typescript
public override async prepare(rawData: unknown): Promise<unknown>
{
    return this.normalise(rawData)
        .trim('title', 'location', 'attendees.*.email')
        .toLowerCase('attendees.*.email');
}
```

#### Defensive defaults

Every chain method follows the same rules so userland never has to pre-guard the payload:

- Missing path or undefined parent → silent no-op.
- Wildcard target that isn't an array → silent no-op.
- Path that crosses a primitive → silent no-op.
- Input to `normalise()` that isn't a plain object → wrapped to `{}`. The original `rawData` reference is never mutated.

#### Async transforms

`.transform()` accepts an `async` callback, so you can mix the chain with IO when you need to:

```typescript
public override async prepare(rawData: unknown): Promise<unknown>
{
    return this.normalise(rawData)
        .trim('title')
        .transform('title', async title =>
        {
            return await generateUniqueSlugFromTitle(title as string);
        });
}
```

Operations apply in declared order, awaiting any async step before the next runs.

#### Where data normalisation lives

The validation chain (`v.string().email()`, `v.number().integer()`, `v.array().unique()`, and so on) **validates** — it asserts conditions on each field and produces errors when they don't hold. The chain does not transform the input.

All reshaping of the payload — trimming whitespace, lowercasing, coercing types, defaulting missing values, renaming keys — has to happen in `prepare()` before the schema runs. `normalise()` is the convenience helper for the common cases; hand-written `prepare()` logic remains available for anything the chain can't express. (One exception needs no `prepare()` at all: form bodies get [schema-guided number / boolean coercion](#validating-html-form-posts) automatically, so `.toNumber(...)` / `.toBoolean(...)` are only needed for shapes that pass doesn't cover — e.g. numeric strings inside a JSON body.)

### Using services in a request class

A `RequestValidation` subclass takes no constructor dependencies. `request.validate(CreateEventRequest)` builds the class with a bare `new`, not through the container, so a constructor such as `constructor(private readonly jwtDecoder: JwtDecoder) {}` would receive `undefined`. Where a service is used decides where it goes:

- **A check on a field that needs a service or the database**, such as whether a postcode is real or a coupon can still be used, is a [custom rule](./custom-rules.md). The container builds a rule class, so its constructor can take any service, and a request-scoped one is the current request's own instance, the same one the controller sees (see [Reaching request data from a rule](./custom-rules.md#reaching-request-data-from-a-rule)). A value that must be unique in a column, or must exist in one, needs no custom rule: see [Database rules](./database-rules.md).
- **Reshaping the input with a service in `prepare()`**, such as decoding a token into a user's id, resolves the service inside `prepare()`, as shown below.
- **Work that is not about the input**, such as loading the record the request changes or checking the user may change it, belongs in the controller after `request.validate()` returns. A controller takes its services through its constructor.

To use a service in `prepare()`, resolve it from the container through the global `app()` helper:

```typescript
// Illustrative — the prepare() of a RequestValidation subclass; JwtDecoder is a service of your own
import { app } from 'voltis/system';
import { JwtDecoder } from '@modules/Auth/Infrastructure/Services/JwtDecoder';

public override async prepare(rawData: unknown): Promise<unknown>
{
    const data = rawData as Record<string, unknown>;
    const jwtDecoder = await app().container.resolve(JwtDecoder);
    const claims = await jwtDecoder.decode(data.token as string);

    return { ...data, ownerId: claims.sub };
}
```

This is the **service-locator** pattern. It's a deliberate trade-off:

- ✅ Works today, no framework wiring required, every framework-registered service is reachable.
- ⚠️ Dependencies are implicit — they don't appear in the class signature, so a reader has to walk `prepare()`'s body to discover what the request class depends on.
- ⚠️ Tests need to bootstrap a container fixture rather than passing mocks via constructor.
- ⚠️ **A request-scoped service resolved this way is a new instance, not the request's own.** `app().container.resolve(...)` is given no request's instances, so it builds a request-scoped service afresh on every call, and the controller sees a different instance for the same request. `prepare()` does run inside the request's scope, so read a request-scoped service through a [request-scoped facade](../core-concepts/facades-and-helpers.md#request-scoped-facades) instead: `await Visit.current()` returns the request's own instance. Resolve only singletons and transients with `app().container.resolve(...)`.

TODO: constructor injection on `RequestValidation` and `CommandValidation` subclasses, with a request-scoped service resolving to the request's own instance, is planned but not yet implemented.

---

## The full request shape

A complete Form Request with every override:

```typescript
import { RequestValidation, v } from 'voltis/validation';

export class CreateEventRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            title:    v.string().required().min(2).max(255),
            location: v.string().optional().max(255),
            status:   v.enum(['draft', 'published', 'cancelled'] as const).default('draft'),
            capacity: v.number().optional().integer().between(1, 1000),
            startsAt: v.localDate().required(),
            endsAt:   v.localDate().required().after(v.ref('startsAt')),
            tags:     v.array(v.string().required().min(2).max(40)).optional().max(10).unique(),
        });
    }

    public override messages(): Record<string, string>
    {
        return {
            'title.required': 'Please provide a title for the event.',
            'endsAt.after':   'The :attribute must come after the start date.',
            'tags.*.min':     'Each tag must be at least :min characters long.',
        };
    }

    public override attributes(): Record<string, string>
    {
        return {
            startsAt: 'start date',
            endsAt:   'end date',
        };
    }

    public override async prepare(rawData: unknown): Promise<unknown>
    {
        const data = (rawData ?? {}) as Record<string, unknown>;
        return {
            ...data,
            title: typeof data.title === 'string' ? data.title.trim() : data.title,
        };
    }
}
```

---

## The 422 response shape

When `request.validate(...)` throws `ValidationException`, the framework's `DefaultExceptionHandler` renders this JSON shape with status `422 Unprocessable Entity` for a request that wants JSON, and otherwise an HTML error page listing the same fields and messages ([Negotiated rendering](../core-concepts/exception-handling.md#negotiated-rendering-json-vs-html)). The one request that gets neither is a form a browser submitted on a route with a session, which is [redirected back to the form](../core-concepts/exception-handling.md#a-failed-form-validation-is-redirected-back):

```json
{
    "code": "validation_failed",
    "message": "422 The given data was invalid.",
    "errors": {
        "title":      ["Please provide a title for the event."],
        "endsAt":     ["The end date must come after the start date."],
        "tags.0":     ["Each tag must be at least 2 characters long."],
        "tags.1":     ["Each tag must be at least 2 characters long."]
    }
}
```

Keys are concrete dot-notation paths (array items use indices, not `*`). Multiple errors per field are returned as a string array.

The `code` field is stable (`"validation_failed"`) so API clients can branch on error type without parsing the human-readable message.

---

## Mismatched and malformed request bodies (415 / 400)

`request.validate(...)` consumes JSON and form bodies. Before the schema runs, the body has to actually be one of those — and the framework distinguishes three distinct failure modes:

| Failure                                                     | Exception                         | Status |
|-------------------------------------------------------------|-----------------------------------|--------|
| Body parses cleanly, contents fail validation rules.        | `ValidationException`             | 422    |
| Body of an acceptable type cannot be parsed.                | `MalformedBodyException`          | 400    |
| Declared `Content-Type` is neither JSON nor a form encoding. | `UnsupportedMediaTypeException`   | 415    |

`UnsupportedMediaTypeException` (415) fires when the `Content-Type` header advertises a media type the endpoint cannot consume (`text/plain`, `application/xml`, ...) — the body is never read, and the offending type is carried on the exception's `mediaType` property. Consumed types are the JSON family — including `+json` structured suffixes (`application/vnd.api+json`, `application/ld+json`, `application/hal+json`) per RFC 6839 — and the two form encodings, `application/x-www-form-urlencoded` and `multipart/form-data`.

`MalformedBodyException` (400) fires when the type was acceptable but the body cannot be parsed as its declared format — a syntactically broken JSON document, an empty body where a document was expected, or a multipart payload whose declared boundary never appears in the body.

A missing `Content-Type` is permitted and the body is parsed as JSON — this matches what most ad-hoc clients (curl with `--data`, casual `fetch` calls) actually send.

The rendered responses are:

```json
{
    "code": "unsupported_media_type",
    "message": "415 Expected request body to be JSON or form data (application/x-www-form-urlencoded or multipart/form-data), but Content-Type was \"text/plain\"."
}
```

```json
{
    "code": "malformed_body",
    "message": "400 The request body is not valid JSON."
}
```

Both `code` values are stable; API clients can branch on them to distinguish "fix your `Content-Type` header" (415) from "the client sent garbage" (400) from "the client sent well-formed data that didn't pass our rules" (422). The original parser error (typically a `SyntaxError`) is preserved on the 400's `cause` for server-side diagnostics and never leaks into the response.

---

## Type inference at the call site

`request.validate(MyRequest)` returns `Promise<InferRequest<MyRequest>>`. The `InferRequest` type extracts the schema's output type from the subclass's `schema()` return type.

If the request's `schema()` chain ends in `.optional()` or `.nullable()`, `InferRequest` reflects that too: the payload type gains `| undefined` / `| null` (via [`InferSchemaOutput`](./schemas-and-fields.md#inferschemaoutput--the-payload-of-a-root-modified-schema)), matching what the run can actually resolve with — so callers of a root-modified request schema narrow before property access.

For this to produce a useful narrow type, the subclass's `schema()` method should rely on inferred return types — not be annotated as `SchemaValidator<any>`:

```typescript
// ✅ GOOD — the inferred return type carries the narrow shape
public override schema()
{
    return v.schema({ name: v.string().required() });
}
// InferRequest<this> resolves to { name: string }

// ❌ BAD — the explicit return type erases the inference
public override schema(): SchemaValidator<any>
{
    return v.schema({ name: v.string().required() });
}
// InferRequest<this> resolves to any
```

The base abstract method intentionally uses `SchemaValidator<any, any, any>` precisely so subclasses can return narrower types without TypeScript variance complaints — leave the inference alone. The two flag parameters are what allow a root-modified schema (`v.schema({ ... }).optional()`) to be returned at all; their payload types are covered above.

### Inferring the error shape

The same inference pipeline produces the *error envelope* type — useful when typing client code that consumes a 422 response (or server code that calls `validateWithoutThrow` and reads the bag directly):

```typescript
import type { InferRequest, InferRequestErrors } from 'voltis/validation';
import { CreateEventRequest } from '@modules/Calendar/Interface/Requests/CreateEventRequest';

type Payload = InferRequest<CreateEventRequest>;
// { title: string; location?: string; ... }

type Errors  = InferRequestErrors<CreateEventRequest>;
// {
//   ''?: string[];                              // schema-root refinements
//   title?: string[];
//   endsAt?: string[];
//   [`tags.${number}`]?: string[];              // per-item tag errors
//   [`attendees.${number}.email`]?: string[];   // deeply-nested per-field
//   ...
// }
```

Single source of truth: the request class. The same `CreateEventRequest` drives the server runtime, and server code that reads the bag gets autocomplete on every possible error path and a compile error when the schema gains or loses a field.

`SchemaErrorPath<Shape>` is also exported if you want the path union as a standalone type for narrowing helpers.

### Checking a browser's input type against the request

Browser code cannot import a request class, since the class imports the framework, which the browser's build refuses ([What browser code may import](../frontend/browser-and-server-code.md)). So a page is written against a plain type of what it sends, kept beside the request, which imports nothing:

```typescript
// modules/Calendar/Interface/Requests/CreateEventInput.ts — read by the server and the browser,
// for a request whose schema validates these four fields
export type CreateEventInput = {
    readonly title: string;
    readonly location?: string;
    readonly startsAt: string;
    readonly endsAt: string;
};
```

`InputMatchesRequest` holds the two together at compile time. Write it once, under the request:

```typescript
// modules/Calendar/Interface/Requests/CreateEventRequest.ts, below the class
import type { InputMatchesRequest } from 'voltis/validation';
import type { CreateEventInput } from '@modules/Calendar/Interface/Requests/CreateEventInput';

export type CreateEventInputMatchesRequest = InputMatchesRequest<CreateEventInput, CreateEventRequest>;
```

It builds nothing and runs nothing. When the two drift apart, that line fails to compile, with one sentence for each mismatch, naming the field by its path:

- **`<field> is missing from the input type`:** the request validates a field the input type does not have.
- **`<field> is not validated by the request`:** the input type has a field the request does not validate.
- **`<field> has a type the request does not accept`:** a number for a date, `null` for a field that is not nullable, or a value an enum does not list. A narrower type, some of an enum's values say, is accepted.

What is compared, and what is not:

- **Every field, nested ones included** (`attendees.*.email`), as JSON carries it: a date, a time or a duration is its text, and a file, which JSON cannot carry, accepts anything.
- **Whether a field is required is not compared.** A field with a default is optional to send, and is present once validated, so the two types cannot be held to the same answer.

It is opt in: a request and its input type compile without it. How a page uses the input type is on [Data and forms](../frontend/data-and-forms.md).

---

## Validating without a Form Request

For one-off validation that doesn't warrant a dedicated class, use the top-level helpers from the `v` namespace:

```typescript
// Illustrative — an action of a controller definition class
import { v } from 'voltis/validation';

public async store(context: Context): Promise<HttpResponse>
{
    const body = await context.request.json<unknown>();

    // Throws ValidationException on failure
    const data = await v.validate(body, {
        title:    v.string().required().min(2),
        location: v.string().optional(),
    });

    // ... use data
}
```

Or the non-throwing variant:

```typescript
const result = await v.validateWithoutThrow(body, {
    title:    v.string().required(),
    location: v.string().optional(),
});

if (!result.success)
{
    return context.response.json({ errors: result.errors.all() }, 422);
}

// result.data is typed
```

Use Form Requests when the schema is reused, when you want custom messages/attributes/prepare, or when you want the cleanest controller code. Use the top-level helpers for ad-hoc cases.

---

## Related

- [Request](../core-concepts/http/request.md) — the `request.validate()` call site, the field-level `body.as()` / `query.as()` accessors, and the raw body reads.
- [Input expansion](../core-concepts/http/input-expansion.md) — how bracket-notation form fields (`user[name]`, `tags[]`) become the nested structure your schema validates.
- [Input transforms](../core-concepts/http/input-transforms.md) — app-wide normalisation (trim, empty-string→null) that runs before validation sees the body.
- [Immutable request input](../core-concepts/http/immutable-input.md) — why validating into a typed object is the sanctioned way to "modify" input.
- [Table repositories — mass assignment](../database/orm/table-repositories.md#mass-assignment) — what a row built from validated input writes, and the columns it may not set.
- [Validation](./index.md) — the full `v.*` field vocabulary the schemas are built from.
- [Data and forms](../frontend/data-and-forms.md) — a Vue page sending a request's input type, and reading its `422` field errors.
- [Views — Forms](../views/forms.md) — a server-rendered form, and the redirect back with its input and errors after a failed validation.
