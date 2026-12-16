# Schemas and fields

A schema is a record of fields. A field is a typed validator with a chainable rule set. Everything in the validation module composes from these two ideas — `v.schema(...)` builds a schema from a shape of fields, and every field type (`v.string()`, `v.number()`, etc.) is a `FieldValidator` subclass with its own chain methods.

Schemas are themselves fields. That's how nested objects and arrays-of-objects work: you can drop a schema directly into another schema's shape, or hand it to `v.array(...)`.

---

## Building a schema

```typescript
import { v } from 'voltis/validation';

const schema = v.schema({
    name:  v.string().required().min(2).max(100),
    age:   v.number().integer().between(0, 120),
    email: v.string().required().email(),
});
```

The shape is a plain object whose values are field validators. Order is preserved in the output — the validated payload's keys come back in the order they were declared.

### Running a schema directly

```typescript
const result = await schema.validateWithoutThrow({ name: 'Luke', age: 30, email: 'luke@example.com' });

if (result.success)
{
    result.data; // typed { name: string; age: number; email: string }
}
else
{
    result.errors.all(); // Record<string, string[]>
}
```

- `schema.validate(data)` — throws `ValidationException` on failure, returns the typed payload on success.
- `schema.validateWithoutThrow(data)` — returns a discriminated `ValidationResult<TypedData>` (narrow with `result.success`).

Both are `async` — schemas can contain async rules (like `email({ dns: true })` or the [database rules](./database-rules.md) `.unique()` and `.exists()`) so the public API is always Promise-returning. For sync-only schemas the overhead is just a microtask.

---

## Keys the schema does not declare

The validated payload holds only the keys the schema declares. Any other key the input carries is left out, with no error, at every level: in a nested schema and in each item of an array of objects as well as at the top.

```typescript
const schema = v.schema({
    title: v.string().required(),
});

await schema.validate({ title: 'Launch', isAdmin: true });
// → { title: 'Launch' }   isAdmin is not in the payload
```

This is deliberate. A client cannot add a field the code never checked, such as `isAdmin`, by sending it, so passing the payload on to a handler or a repository never stores more than the schema allows. Two consequences are worth knowing:

- **A misspelt key is lost, not reported.** A client sending `titel` gets the `title` field's own error when `title` is required. When `title` is optional, the payload simply has no `title`.
- **The input itself still holds every key.** `request.body` and `request.json()` return everything the client sent; only the validated payload is reduced to what the schema declares.

### Accepting an object with open-ended keys

A schema can only accept keys it names, so a field whose keys are not known in advance, such as a `metadata` object of labels the client chooses, cannot pass through it. Until the planned record and JSON fields exist, read such a field from the request body yourself, after `request.validate()`, and check it by hand:

```typescript
// modules/Calendar/Interface/Controllers/CalendarController.ts
import { Context, Controller, HttpResponse, bindController } from 'voltis/http';
import { ValidationException } from 'voltis/validation';
import { CreateEventRequest } from '@modules/Calendar/Interface/Requests/CreateEventRequest';

export class CalendarControllerDefinition extends Controller
{
    private static readonly MAXIMUM_METADATA_KEYS: number = 20;

    public async store(context: Context): Promise<HttpResponse>
    {
        // The schema checks the fields it declares, and leaves `metadata` out.
        const data = await context.request.validate(CreateEventRequest);
        const metadata = await this.readMetadata(context);

        return context.response.json({ title: data.title, metadata });
    }

    /**
     * The request's `metadata` object, checked by hand: an object of at
     * most twenty keys, every value a string.
     */
    private async readMetadata(context: Context): Promise<Record<string, string>>
    {
        const submitted = await context.request.body.get('metadata');

        if (submitted === null)
        {
            return {};
        }

        if (typeof submitted !== 'object' || Array.isArray(submitted) || submitted instanceof File)
        {
            throw new ValidationException({ metadata: ['The metadata must be an object.'] });
        }

        const entries = Object.entries(submitted);

        if (entries.length > CalendarControllerDefinition.MAXIMUM_METADATA_KEYS)
        {
            throw new ValidationException({ metadata: ['The metadata may hold at most 20 keys.'] });
        }

        if (entries.some(([, value]) => typeof value !== 'string'))
        {
            throw new ValidationException({ metadata: ['Every metadata value must be text.'] });
        }

        return Object.fromEntries(entries) as Record<string, string>;
    }
}

export const CalendarController = bindController(CalendarControllerDefinition);
```

Throwing `ValidationException` makes a failed check answer as any failed validation does: a `422` with the field's errors, or, for a form a browser submitted on a route with a session, a redirect back to the form with the errors flashed.

What the schema would have done for the field, the code now has to do itself:

- **Errors arrive in two rounds.** `request.validate()` throws first when a declared field fails, so the client sees the problem with `metadata` only after fixing the others. To report both at once, catch the first `ValidationException`, run the check, and throw one exception holding both error maps (`error.errors`).
- **Nothing is coerced.** Schema-guided coercion only reaches declared fields, so a form post's values arrive as strings, and in a `multipart/form-data` body a value can be a `File`.
- **Nothing is bounded but the body size.** Only `http.maxBodySize` limits how many keys the object holds, how long each value is and how deeply it nests: check each limit yourself. Measure a string's length in code points (`[...value].length`), not with `.length`, which counts UTF-16 code units.
- **A key that could change a prototype never arrives.** A body holding an own `__proto__` key, or a `constructor` key holding a `prototype` key, is refused with `400 unsafe_input_key` before your code runs ([Input expansion](../core-concepts/http/input-expansion.md#a-key-that-could-change-a-prototype-400-unsafe_input_key)), so the object is safe to copy into another. JSON you parse yourself from `request.text()` is not checked: parse it with [`PrototypeSafeJson.parse()`](../utilities/prototype-safe-json.md).
- **The value is read-only.** Request input is deep-frozen, so copy it (`structuredClone(value)`) before changing it.
- **The types do not know the field.** The validated payload's type has no `metadata`, and `InputMatchesRequest` reports `metadata is not validated by the request` when the page's input type declares it. Compare the input type without the field instead: `InputMatchesRequest<Omit<CreateEventInput, 'metadata'>, CreateEventRequest>`.
- **`prepare()` cannot keep the field.** What `prepare()` returns is validated by the schema, which leaves the field out like any other undeclared key.

TODO: `v.record()`, for an object whose values all pass one field, and `v.json()`, for any JSON value, are planned but not yet implemented.

---

## Field types

Every field type lives on the `v` namespace and returns a chainable validator.

| Constructor   | Field class      | Output type                     | Notes                                                |
|---------------|------------------|---------------------------------|------------------------------------------------------|
| `v.string(options?)` | `StringField` | `string`                 | The largest rule surface — formats, lengths, character classes, networks. `options.maxBytes` holds it to a byte limit — see [Framework-level string ceiling](#framework-level-string-ceiling). |
| `v.number()`  | `NumberField`    | `number`                        | NaN is rejected at the type check. `Infinity` allowed unless `.finite()` is added. No string-to-number coercion. |
| `v.boolean()` | `BooleanField`   | `boolean`                       | Strictly checks for raw `boolean`. No truthy/falsy or `"true"` coercion — normalise in `prepare()` if you need it. |
| `v.array(item)` | `ArrayField`   | `Array<InferFieldOutput<Item>>` | `item` can be a field validator OR a `SchemaShape` (auto-wraps in `v.schema()` for the array-of-objects case). |
| `v.enum(values)` | `EnumField`   | union of the literal values     | Pass the array `as const` for literal-union narrowing. |
| `v.instant()` | `InstantField`   | `Instant`                       | Strict ISO 8601 instant with offset. See [DateTime validation](../datetime/validation.md). |
| `v.localDate()` | `LocalDateField` | `LocalDate`                   | Strict `yyyy-MM-dd`. |
| `v.localTime()` | `LocalTimeField` | `LocalTime`                   | Strict `HH:mm:ss[.SSS]`. |
| `v.localDateTime()` | `LocalDateTimeField` | `LocalDateTime`           | Strict `yyyy-MM-ddTHH:mm:ss[.SSS]`, no offset. |
| `v.zonedDateTime()` | `ZonedDateTimeField` | `ZonedDateTime`           | ISO 8601 with offset, `[Zone]` suffix optional. |
| `v.duration()` | `DurationField` | `Duration`                     | ISO 8601 duration (`P1DT2H` etc.). |
| `v.password()` | `PasswordField` | `string`                        | String field plus password-composition checks. |
| `v.file()`    | `FileField` *(not supported yet)* | `UploadedFile` | Not supported yet: calling it throws `FileFieldNotSupportedError`. File-upload validation is planned. |
| `v.phone()`   | `PhoneField` *(not supported yet)* | `string`      | Not supported yet: calling it throws `PhoneFieldNotSupportedError`. Phone-number validation is planned. |
| `v.schema(shape)` | `SchemaValidator` | `InferSchema<Shape>`        | A schema **is** a field, so it nests anywhere a field is accepted. |

See [Rules reference](./rules.md) for every rule on every field type.

---

## Universal chain methods

Every field type inherits these from `FieldValidator`. They work the same way on every field.

| Method                       | Purpose                                                                                                |
|------------------------------|--------------------------------------------------------------------------------------------------------|
| `.required()`                | Field must be provided. Resets any prior `.default()`.                                                 |
| `.optional()`                | Field may be absent — the key is omitted from the output. Resets any prior `.default()`.               |
| `.nullable()`                | Accept `null` as a valid value (otherwise null is a rejection). Orthogonal to required/optional/default. |
| `.nullish()`                 | Shorthand for `.optional().nullable()` — the key may be absent **and** the value may be `null`. Inferred type becomes `key?: Output \| null`. |
| `.default(value)`            | If the field is absent on input, fill in `value`. The output always contains the key.                  |
| `.equalTo(value\|ref)`       | Compare value with `===` (or `Date.getTime()` for dates). Accepts a literal or `v.ref(path)`.         |
| `.notEqualTo(value\|ref)`    | Inverse of `.equalTo`.                                                                                 |
| `.bail()`                    | Positional — every rule pushed AFTER `.bail()` short-circuits **this field** on first failure. Other fields keep validating. |
| `.when(path, spec)`          | Apply different rules based on another field's value. See [Cross-field constraints](./cross-field.md). |
| `.message(text)`             | Override the failure message of the immediately-preceding rule. Supports `:placeholder` substitution.  |
| `.rule(name, parameters?)`   | Reference a named custom rule registered on the framework's `RuleRegistry`. See [Custom rules](./custom-rules.md). |
| `.custom(predicate)`         | Inline custom check. `predicate` returns `true` or a string message. Sync or async.                    |

---

## Presence semantics: `.required()` / `.optional()` / `.default()`

These three methods all mutate a coherent triple of state (`optionalField`, `hasDefaultValue`, `defaultValue`). The latest chain call always wins:

| Chain                          | Effect                                                                |
|--------------------------------|-----------------------------------------------------------------------|
| `.required()`                  | Required. No default. Missing → required error.                       |
| `.optional()`                  | Optional. No default. Missing → key omitted from output.              |
| `.default(x)`                  | Required output. Missing → default `x` is filled in and emitted.      |
| `.default(x).required()`       | Required. No default. (`.required()` clears the default.)             |
| `.default(x).optional()`       | Optional. No default. (`.optional()` clears the default.)             |
| `.required().default(x)`       | Required output. Missing → default `x` is emitted.                    |
| `.optional().default(x)`       | Required output. Missing → default `x` is emitted.                    |

The "latest call wins" rule means there is no surprising silent fallback to a default after `.required()` — the chain you wrote is what runs.

### `.optional()` and `.nullable()` are orthogonal

`.optional()` controls whether the **key** may be absent from the input. `.nullable()` controls whether `null` is an accepted **value**. They never substitute for each other — `.optional()` does not also accept `null`, and `.nullable()` does not also make the key absent.

| Modifier                  | Explicit `null` input                       | Absent key (`undefined`)                                  |
|---------------------------|---------------------------------------------|-----------------------------------------------------------|
| `.required()` (default)   | Validation error (null rejection)           | Validation error (required)                               |
| `.nullable()`             | Preserved as `null` in the output           | Validation error (required)                               |
| `.optional()`             | Validation error (null rejection)           | Key omitted from the output                               |
| `.optional().nullable()`  | Preserved as `null` in the output           | Key omitted from the output                               |
| `.nullish()`              | Preserved as `null` in the output           | Key omitted from the output                               |

A null rejection on a field that must be sent, `.required()` or the default, is worded as the field being required (`The :attribute field is required.`, or your `required` message), since a form sends a field left empty as `null`; on an optional field, or one with a default, it reads `This :attribute must not be null.` The table above is what passes and fails, which the wording does not change.

This matters for PATCH-style APIs where `null` is the explicit "clear this value" signal — a `.optional()` field that silently treated `null` as absent would drop the caller's intent. If your field can be cleared by `null` and omitted by absence, use `.optional().nullable()` — or its shorthand `.nullish()`, which is exactly equivalent.

The same matrix applies to nested schemas (`v.schema({...}).optional()` dropped inside another schema's shape), array items (`v.array(v.string().optional())`), and every other field type.

### Top-level schema presence

The same modifiers work when applied to the **whole schema**, not just to its fields:

| Schema chain                      | Input               | Result                                           |
|-----------------------------------|---------------------|--------------------------------------------------|
| `v.schema({ ... })`               | `undefined` or `null` | `{ success: false }` with an "expected payload" error |
| `v.schema({ ... }).optional()`    | `undefined` (or `null`) | `{ success: true, data: undefined }`             |
| `v.schema({ ... }).nullable()`    | `null`              | `{ success: true, data: null }`                  |
| `v.schema({ ... }).optional().nullable()` | `undefined`   | `{ success: true, data: undefined }`             |
| `v.schema({ ... }).optional().nullable()` | `null`        | `{ success: true, data: null }`                  |

A top-level optional schema treats absent input as a clean pass — the caller gets `success` with an `undefined` data field, not a failure with an empty errors bag. Pair this with a default if you want a shaped value even on absent input:

```typescript
const schema = v.schema({ title: v.string().required() }).optional();
const result = await schema.validateWithoutThrow(undefined);
// result.success === true, result.data === undefined
// result.data is typed `{ title: string } | undefined`
```

The result **type** mirrors this table. A schema chain ending in `.optional()` types the success `data` as `InferSchema<Shape> | undefined`, and `.nullable()` adds `| null` — the [`InferSchemaOutput`](#type-inference) type. Callers of a root-modified schema therefore narrow before property access, exactly as the runtime demands:

```typescript
if (result.success && result.data !== undefined)
{
    result.data.title; // safe — narrowed back to the object shape
}
```

> **Note** — the `(or null)` row for `v.schema().optional()` is a **request-boundary special case**: when a top-level schema receives `null`, the framework treats it the same as an absent body (an HTTP client sending `null` as the JSON body is conventionally "no payload"). This conflation only applies to the top-level schema and does not extend to nested fields or nested schemas — those follow the strict matrix in the previous section. If you want a top-level schema to surface `null` as a distinct value, use `.nullable()` instead of (or alongside) `.optional()`.

---

## Type inference

The validation module is fully type-inferred. You declare a schema as data, and TypeScript reads the resulting types directly off the chain:

```typescript
const schema = v.schema({
    title:    v.string().required().min(2),
    location: v.string().optional(),
    capacity: v.number().integer().between(1, 1000),
    tags:     v.array(v.string()).min(1),
});

type Input = InferSchema<typeof schema['shape']>;
// {
//   title: string;
//   location?: string;
//   capacity: number;
//   tags: string[];
// }
```

Userland rarely needs to write `InferSchema<...>` by hand — the controller call `await context.request.validate(MyRequest)` already returns the inferred type. When you do need to name the validated payload type — typically to type a service or domain function that consumes it — use **`InferRequest<MyRequest>`**:

```typescript
import type { InferRequest } from 'voltis/validation';
import { CreateEventRequest } from '@modules/Calendar/Interface/Requests/CreateEventRequest';

export async function createEvent(data: InferRequest<CreateEventRequest>): Promise<void>
{
    // `data` is fully typed — every field declared in
    // CreateEventRequest.schema() is reflected here.
}
```

`InferRequest<MyRequest>` is the type-level companion of `request.validate(MyRequest)`: same input class, same output payload type. Note that `InferRequest` takes the **instance** type of the request class (`InferRequest<MyRequest>`), not the constructor type (`typeof MyRequest`) — the constraint is `extends RequestValidation`, which references the instance. Use it wherever a function needs to accept the validated shape that a `RequestValidation` produces.

For the rarer case of typing a function against a raw schema shape (not tied to a `RequestValidation` class), the lower-level `InferSchema<Shape>` is also exported:

```typescript
import type { InferSchema } from 'voltis/validation';

const eventShape = {
    title:    v.string().required().min(2),
    capacity: v.number().integer().between(1, 1000),
} as const;

export async function processEvent(data: InferSchema<typeof eventShape>): Promise<void>
{
    // `data` is { title: string; capacity: number }
}
```

### `InferSchemaOutput` — the payload of a root-modified schema

`InferSchema<Shape>` is the object shape alone. When the schema chain itself ends in `.optional()` or `.nullable()`, the run's payload is wider: `validate()` resolves with `undefined` for an absent input and `null` for a null input (see [Top-level schema presence](#top-level-schema-presence)). **`InferSchemaOutput`** names that exact type — `InferSchema` plus `| undefined` when the schema-level optional flag is set and `| null` when the nullable flag is set:

```typescript
import type { InferSchemaOutput } from 'voltis/validation';

const draftShape = {
    title: v.string().required(),
} as const;

// The payload of `v.schema(draftShape).nullable()` — the two boolean
// parameters are the schema-level optional / nullable flags.
type DraftPayload = InferSchemaOutput<typeof draftShape, false, true>;
// { title: string } | null
```

You rarely write it by hand — `validate()`, `validateWithoutThrow()`, and `InferRequest` already carry it — but it is the type to reach for when a function consumes the result of a root-modified schema run.

### Inferring the error shape too

The validation module also exposes the *error side* of the pipeline as a type, so client code consuming a 422 response gets autocomplete for every possible error key:

```typescript
import type { InferErrors, InferRequestErrors, SchemaErrorPath } from 'voltis/validation';

type Errors = InferErrors<typeof schema['shape']>;
// {
//   ''?: string[];                   // schema-root refinements (`.refine(...)`)
//   title?: string[];
//   location?: string[];
//   capacity?: string[];
//   tags?: string[];                 // array-level rules (`.min`, `.unique`, ...)
//   [`tags.${number}`]?: string[];   // per-item rules on each tag
// }
```

For a `RequestValidation` subclass, use `InferRequestErrors<RequestType>` to get the same shape directly from the request class:

```typescript
import type { InferRequestErrors } from 'voltis/validation';

type Errors = InferRequestErrors<typeof CreateEventRequest>;
```

`SchemaErrorPath<Shape>` exposes the path union as a standalone type if you need narrowing helpers — `'title' | 'endsAt' | \`tags.${number}\` | ''` and so on.

These types are for server code that reads the bag. Browser code cannot import a request class, so a Vue page types a `422`'s messages with `FieldErrors<InputType>` from `voltis/client`, over a plain input type the request is checked against ([Data and forms](../frontend/data-and-forms.md)). Its paths are the same ones, nested paths included, read from the input type instead of the schema (`FieldErrorPath<InputType>`, [The browser client](../frontend/client.md#the-paths-fields-is-typed-by)). On the server the integration is via an `as` cast on the runtime `ErrorBag`:

```typescript
const result = await schema.validateWithoutThrow(data);

if (!result.success)
{
    const errors = result.errors.all() as InferErrors<typeof schema['shape']>;
    errors.title;                   // typed: string[] | undefined
    errors['tags.0'];               // typed
    errors[''];                     // typed — root-refinement key
}
```

A future ticket will parameterise `ErrorBag` itself so the cast isn't needed. The types are stable now.

---

## Nested schemas

A schema is a `FieldValidator`, so it nests directly inside another schema:

```typescript
const userSchema = v.schema({
    name: v.string().required(),
    address: v.schema({
        line1:    v.string().required(),
        postcode: v.string().required(),
    }),
});

// Validated output:
//   { name: string;
//     address: { line1: string; postcode: string } }
```

Nested schemas can carry their own messages and attributes, and the framework will prefix them with the mount path automatically — `'line1.required'` declared on the inner schema becomes `'address.line1.required'` when looked up against the actual failure path.

Refinements (`.refine(...)`) on a nested schema also fire relative to the mount path. See [Cross-field constraints](./cross-field.md).

---

## Arrays

`v.array(item)` accepts two forms.

### Arrays of primitives

```typescript
v.schema({
    tags: v.array(v.string().required().min(2)).optional().max(10).unique(),
});
```

The validated output is `string[]`. Errors land at indexed paths:

```json
{ "tags.0": ["Must be at least 2 characters."] }
```

### Arrays of objects — explicit form

```typescript
v.schema({
    attendees: v.array(v.schema({
        name:  v.string().required(),
        email: v.string().required().email(),
    })),
});
```

### Arrays of objects — shorthand

Same result, less typing:

```typescript
v.schema({
    attendees: v.array({
        name:  v.string().required(),
        email: v.string().required().email(),
    }),
});
```

When `v.array(...)` receives a plain object (not a `FieldValidator`), it auto-wraps the shape in `v.schema()`. The two forms produce identical runtime behaviour and identical error paths (e.g. `attendees.0.email`).

### Inner item presence semantics

`.required()`, `.optional()`, and `.nullable()` on the **inner item** validator behave as follows:

| Inner-item modifier   | `null` input slot                  | `undefined` input slot                                        |
|-----------------------|------------------------------------|---------------------------------------------------------------|
| `.required()` (default) | Validation error at the indexed path | Validation error at the indexed path                          |
| `.nullable()`         | Preserved as `null` in the output  | Validation error at the indexed path                          |
| `.optional()`         | Validation error at the indexed path | Preserved as `undefined` in the output (positions stay aligned) |
| `.optional().nullable()` | Preserved as `null` in the output | Preserved as `undefined` in the output                       |

Absent (`undefined`) and null (`null`) slots are **positional** — the validated output array has the same length as the input, and `output[i]` always corresponds to `input[i]`. Errors emitted at indexed paths likewise align with input positions, so a caller can iterate the two arrays in lockstep without re-mapping indices.

### Array rules

| Method                            | Default message                          |
|-----------------------------------|------------------------------------------|
| `.min(n)`                         | `Must have at least :min items.`         |
| `.max(n)`                         | `Must have no more than :max items.`     |
| `.between(low, high)`             | `Must have between :min and :max items.` |
| `.size(n)`                        | `Must contain exactly :size items.`      |
| `.unique()`                       | `Items must be unique.`                  |
| `.unique(selector)`               | `Items must be unique.`                  |
| `.unique({ compare })`            | `Items must be unique.`                  |
| `.uniqueByReference()`            | `Items must be unique.`                  |

`.unique()` defaults to **deep structural equality** — so two object instances with the same shape are treated as duplicates, which is the right behaviour for the common case of arrays of JSON-shaped objects. Optionally take a selector to dedup by a projected key, or pass `{ compare }` for a fully custom pairwise predicate (case-insensitive strings, fuzzy numeric tolerance, locale-aware comparison, ...).

```typescript
v.array({ id: v.string().required(), value: v.string() }).unique(item => item.id);

v.array(v.string()).unique({
    compare: (left, right) => left.toLowerCase() === right.toLowerCase(),
});
```

`.uniqueByReference()` opts into the underlying `Set`'s reference-equality semantics — useful when uniqueness is genuinely defined by instance identity (framework-owned service instances, DOM nodes, etc.). For plain JSON arrays you almost always want `.unique()`. See [Rules reference](./rules.md#arrayfield) for the full breakdown including cycle handling and complexity notes.

### Framework-level item cap

Every `v.array(...)` field is also subject to a framework-level cap on the number of items it will iterate. The cap runs **before** per-item validation begins, so an oversized input is rejected with a single error rather than allocating a `ValidationContext` and awaiting the inner validator for every entry.

This is a separate concern from the chainable `.max(n)` rule:

- `.max(n)` is a **per-schema author-time choice** that produces a regular validation error when the array is longer than the configured maximum. It is checked **before** per-item validation too, so an array longer than the maximum is refused without validating a single item — see [A declared bound is checked before the items](#a-declared-bound-is-checked-before-the-items).
- The framework cap is a **resource-safety guard** that applies to every array field — including optional `v.array(...)` fields with no explicit `.max(...)` — to prevent an unbounded per-item loop on a public endpoint from exhausting heap or saturating the event loop before the HTTP layer can respond.

The cap is configured via `config/validation.ts` and defaults to **1 000 items**:

```typescript
// config/validation.ts
export const validationConfig = {
    maxArrayItems: 1_000,
};
```

When the cap is exceeded the field emits a single error at its own path:

```json
{ "tags": ["The tags field cannot contain more than 1000 items."] }
```

Override the message per request via the `<path>.maxArrayItems` custom-message key (mirrors the config key, same convention as `<path>.required`, `<path>.type`, `<path>.null`).

#### `.max(n)` lifts the cap on a per-field basis

An explicit `.max(n)`, `.between(_, n)`, or `.size(n)` on the array field **lifts the iteration cap** for that field when `n` is higher than the framework default. The route author has explicitly declared the upper bound they want to accept, so the safety net steps aside:

```typescript
// Endpoint that legitimately accepts up to 5 000 IDs.
v.schema({
    bulkIds: v.array(v.string()).max(5_000),
});
```

With the default `validation.maxArrayItems: 1000`, this endpoint accepts payloads of up to 5 000 items even though the framework default is lower. No global config change required.

The cap is lifted **upward** but never lowered. `.max(50)` against a framework cap of 1 000 keeps the cap at 1 000 — the schema's chainable rule still rejects arrays of 51-1 000 with its own `"Must have no more than 50 items."` message, so existing wording is preserved, and it rejects them before any item is validated.

#### A declared bound is checked before the items

An array longer than its declared upper bound is refused by its length rules alone, with their own messages and overrides, before any item is validated. The bound is `.max(n)`, `.between(_, n)` or `.size(n)`, or the smallest of them when several are declared. Items can be costly to check — a [database rule](./database-rules.md#arrays) runs a query per distinct item — and the bound refuses the array whatever its items hold.

```typescript
// Illustrative — assumes the teams table from Declaring tables
// Three ids against .max(2): one error, and no id is looked up.
v.schema({
    teamIds: v.array(v.number().exists(teams.id)).max(2),
});
// → { "teamIds": ["Must have no more than 2 items."] }
```

An array within its bound has every item validated as before, and the other array-level rules — `.unique()`, and `.min(n)` or `.size(n)` on a shorter array — still run only once every item has passed.

---

## Strings

The most expansive field type. See [Rules reference](./rules.md#stringfield) for the full list — highlights:

```typescript
v.string()
    .required()
    .min(2).max(255)
    .email({ strict: true, dns: true, spoof: true })  // dns: true makes this async
    .startsWith('https://')
    .uuid()
    .url()
    .ip().ipv4().ipv6()
    .json()
    .slug()
    .alpha().alphaNumeric().alphaDash()
    .lowercase().uppercase()
    .in(['admin', 'user'])
    .regex(/pattern/)
    .matches(/pattern/, 'Optional fallback message');
```

### Framework-level string ceiling

Every `v.string()` and `v.password()` field is held to a framework-level ceiling on its length. It runs after the type check and **before** any rule, so a value over it is refused with a single error before a pattern, a [database rule](./database-rules.md) or a password hash reads it. Without it, a string field with no `.max(n)` would hand a value as large as the [request size limit](../core-concepts/http/request-size-limits.md) allows (16 MiB by default) to every rule after it.

This is a separate concern from the chainable `.max(n)` rule, as the [item cap](#framework-level-item-cap) is for arrays:

- `.max(n)` is a **per-field author-time choice**, counted in the unit you pick, with its own message.
- The ceiling is a **resource-safety guard** that applies to every string field, including the ones with no `.max(n)`.

The ceiling is configured via `config/validation.ts` and defaults to **65,536 characters**. A character here is a Unicode code point, the unit `.max(n)` counts in by default (see [What "length" means](./rules.md#what-length-means)):

```typescript
// config/validation.ts
export const validationConfig = {
    maxArrayItems: 1_000,
    maxStringLength: 65_536,
};
```

`maxStringLength` is optional: an app whose file leaves it out gets 65,536. A value that is present must be a whole number of at least 1, or the boot fails with `ValidationConfigInvalidError` naming the key.

When the ceiling is exceeded the field emits a single error at its own path:

```json
{ "bio": ["The bio field cannot be longer than 65536 characters."] }
```

Override the message per request via the `<path>.maxStringLength` custom-message key, which matches the setting's name.

#### `.max(n)` raises it for one field

A `.max(n)` or `.size(n)` higher than the ceiling raises it to `n` for that field, so a field that takes long text says so where it is declared, with no global config change:

```typescript
v.schema({
    // An article body of up to 200,000 characters.
    body: v.string().max(200_000),
});
```

The ceiling is raised but never lowered. `.max(280)` keeps it at 65,536: a value of 281 to 65,536 characters gets `.max`'s own message, and a longer one the ceiling's. When a field has several, the last `.max(n)` or `.size(n)` in its chain sets the raised ceiling.

#### `v.string({ maxBytes })`: a limit in bytes

`v.string()` takes an options object whose `maxBytes` holds the field to that many UTF-8 bytes in place of the character ceiling. It suits a value stored in a column that counts bytes, or a field better bounded by size than by characters. Every character takes at least one byte, so `maxBytes` bounds the number of characters too:

```typescript
import { ByteSize } from "voltis/utilities";
import { v } from "voltis/validation";

const schema = v.schema({
    // A pasted document, bounded by its size.
    document: v.string({ maxBytes: ByteSize.mebibytes(1) }),
});
```

Over the limit the field emits `The document field cannot be larger than 1048576 bytes.`, overridable via the `<path>.maxBytes` custom-message key. `maxBytes` must be a whole number of at least 1, or the field throws as it is built. The options object's type is `StringFieldOptions`, exported from `voltis/validation`.

`.max(n, { lengthUnit: LengthUnit.Bytes })` checks a byte budget too, as a rule in the chain with `.max`'s message; `maxBytes` checks it before any rule runs, as the ceiling does.

#### `v.string({ allowNulCharacter })`: a NUL character

A string field refuses a value holding a NUL character (`U+0000`), after the ceiling and before any rule runs. PostgreSQL stores no NUL in text or in a JSON document, so such a value would pass every rule and then fail at the database, answering the request with a `500` where a `422` belongs. A JSON body's `\u0000` escape and a form's `%00` both arrive as one. The field emits `The title field must not contain a NUL character.`, overridable via the `<path>.nulCharacter` custom-message key. Every other control character passes, so check for those with a rule when a field should refuse them.

A field whose value never reaches the database as text can let a NUL through:

```typescript
import { v } from "voltis/validation";

const schema = v.schema({
    // Compared against a value held in memory, never stored.
    signature: v.string({ allowNulCharacter: true }),
});
```

Store a value that holds arbitrary bytes in a `bytea` column, as bytes, rather than as text.

#### Over the ceiling, the ceiling's message wins

A value over the ceiling in force gets the ceiling's message, whatever the field's `.max(n)` says. On `v.string().max(200_000)`, a value of 200,001 characters is refused by the raised ceiling with `cannot be longer than 200000 characters.`, so a `<path>.max` override does not reach it: write a `<path>.maxStringLength` override as well if the wording matters. Arrays behave the same way with `maxArrayItems`.

A `.max(n)` counted in graphemes raises the ceiling to `n` characters, but `n` graphemes can hold more characters than that: an accented letter written as a letter and a combining accent is one grapheme and two characters. Give such a field a `maxBytes` large enough for its longest value.

#### What the ceiling does not cover

The date and time fields parse fixed formats, and enum fields compare a value against a fixed list, so neither has a ceiling. Every body is held to the [request size limit](../core-concepts/http/request-size-limits.md) before it is parsed, and a body read with `request.bodyStream()` is not validated at all (see [Request body streaming](../core-concepts/http/request-body-streaming.md)).

---

## Numbers

```typescript
v.number()
    .required()
    .integer()
    .finite()
    .positive().negative()
    .min(0).max(100).between(0, 100)
    .greaterThan(0).lessThan(100)
    .greaterThanOrEqual(0).lessThanOrEqual(100)
    .multipleOf(5);
```

Every comparison rule accepts either a literal `number` or a `v.ref(path)` for cross-field comparisons:

```typescript
v.schema({
    min: v.number().required(),
    max: v.number().required().greaterThan(v.ref('min')),
});
```

No string-to-number coercion: `"42"` is a type error, not a number that happens to be encoded as a string. Use `prepare()` on a Form Request if you need to coerce string-typed inputs (e.g. from query strings).

---

## Dates and times

The validation module ships **six** datetime validators, each backed by a dedicated immutable type from `voltis/datetime`. Each validator accepts only the canonical ISO 8601 wire form for its type by default; a `{ format: 'token' }` option opts into a custom token-based parser when the wire shape doesn't match.

```typescript
import { Instant, LocalDate } from 'voltis/datetime';

v.schema({
    startsAt: v.instant().required(),                                   // → Instant
    endsAt:   v.instant().required().after(v.ref('startsAt')),
    birthday: v.localDate().required().before(LocalDate.today()),       // → LocalDate
    opensAt:  v.localTime().required(),                                  // → LocalTime
    runAt:    v.zonedDateTime({ requireZoneSuffix: true }).required(),   // → ZonedDateTime
    timeout:  v.duration({ allowCalendarUnits: false }).required(),      // → Duration
});
```

The output of each validator is the corresponding `voltis/datetime` value — never `Date`, never `string`. Pick the validator whose type matches the value you're modelling (timestamps → `v.instant()`, birthdays → `v.localDate()`, recurring local times → `v.localTime()`, calendar invites that must render in their origin zone → `v.zonedDateTime()`, etc.). See [The DateTime type model](../datetime/type-model.md) for the decision rules.

### Construction options

Every validator takes an options object at construction time:

```typescript
v.instant({ format?: string, precision?: 'seconds' | 'milliseconds' });
v.localDate({ format?: string });
v.localTime({ format?: string, precision?: 'seconds' | 'milliseconds' });
v.localDateTime({ format?: string, precision?: 'seconds' | 'milliseconds' });
v.zonedDateTime({ format?: string, requireZoneSuffix?: boolean });
v.duration({ allowCalendarUnits?: boolean });   // no `format` — ISO 8601 duration only
```

`{ format }` accepts the same [Voltis format tokens](../datetime/formatting.md#format-tokens--formattoken--locale-) that `.format(token)` uses on each type — `yyyy`, `MM`, `dd`, `HH`, `mm`, `ss`, `SSS`, `XXX`, etc. With a format set, the canonical ISO form is no longer accepted.

```typescript
v.localDate({ format: 'dd/MM/yyyy' }).required();    // accepts '15/06/2024'
v.localTime({ format: 'h:mm a' }).required();         // accepts '9:30 AM'
v.instant({ precision: 'seconds' }).required();       // rejects '...123Z' inputs
```

### Comparison rules

All five comparison methods are available on every datetime validator. Bounds accept the type itself, an ISO string, or a `v.ref('path')`.

```typescript
.after(boundary)
.before(boundary)
.afterOrEqual(boundary)
.beforeOrEqual(boundary)
.between(low, high, { inclusive?: boolean })
```

```typescript
v.localDate().required().before(LocalDate.today());         // typed instance
v.localDate().required().before('2024-12-31');               // ISO string
v.localDate().required().before(v.ref('end'));               // cross-field ref
```

`between(low, high)` throws at schema-build time when both bounds are concrete typed instances and `low > high` — see [DateTime validation](../datetime/validation.md#inverted-range-guard) for the full guard semantics.

For the full datetime validation surface — error messages, format-token grammar, worked examples — see the dedicated **[DateTime validation](../datetime/validation.md)** doc.

---

## Enums

`v.enum(values)` validates against an explicit list of allowed values. Pass the array `as const` for TypeScript to infer the literal union rather than `string[]`:

```typescript
const schema = v.schema({
    role: v.enum(['admin', 'user', 'guest'] as const).required(),
});

const result = await schema.validateWithoutThrow({ role: 'admin' });
if (result.success)
{
    const role: 'admin' | 'user' | 'guest' = result.data.role;
}
```

Without `as const`, the TypeScript type widens to `string` and the literal union narrowing is lost.

---

## Booleans

```typescript
v.schema({
    accepted: v.boolean().required(),
});
```

Strict — only accepts raw `true` or `false`. If your client sends `"true"` or `"1"` strings (e.g. from a form-encoded payload), normalise them in `RequestValidation.prepare()`:

```typescript
public override async prepare(rawData: unknown): Promise<unknown>
{
    const data = (rawData ?? {}) as Record<string, unknown>;
    return {
        ...data,
        accepted: data.accepted === 'true' || data.accepted === true,
    };
}
```

---

## Passwords

`v.password()` is a string field plus the standard password-composition rules. The `.min(n)` chain method enforces length; the composition rules check character classes:

```typescript
v.schema({
    password: v.password().required()
        .min(12)
        .letters()
        .mixedCase()
        .numbers()
        .symbols(),
});
```

Each composition rule checks that the password contains AT LEAST ONE character of that class. See [Rules reference](./rules.md#passwordfield) for default messages.

Like `v.string()`, a password field is held to the [string ceiling](#framework-level-string-ceiling) before its rules run. It has no `.max(n)`, so the ceiling is its upper bound: a password longer than 65,536 characters is refused before it is checked or hashed.

---

## File and phone — coming soon

File-upload and phone-number validation are planned for a future release. `v.file()` and `v.phone()` are on the `v` namespace already, but neither is supported yet, and calling either one throws:

- **`v.file()` throws `FileFieldNotSupportedError`.**
- **`v.phone()` throws `PhoneFieldNotSupportedError`.**

The schema that declares either field throws as it is built, before it checks any value, so no application can take any object as an uploaded file, or any string as a phone number, by mistake. The error is a mistake in the code, not a failed validation, so a request that reaches it is answered with a `500`, not a `422`.

Until file-upload validation ships, leave a file out of the schema and read it with `request.body.get()`, which gives the `File` the browser sent (see [Multipart files pass through as `File`](../core-concepts/http/request.md#multipart-files-pass-through-as-file)). Check its size and type in your own code, and validate the form's other fields with the schema as usual.

Or keep the file away from the app altogether: the browser uploads it straight to an S3 bucket, or any storage that speaks the S3 API, through a short-lived upload URL your server signs, and the bucket's CORS settings must let your app's origin send the upload. The form then sends only the file's key, which the schema validates as a string.

- **Bun's built-in S3 client** signs an upload URL with `presign()` and `method: "PUT"`. The URL works for one key and expires, but it does not limit the file's size, so read the stored file's size before you keep it.
- **The AWS SDK** can also limit the size, and the storage refuses an upload that breaks the limit: a presigned POST (`@aws-sdk/s3-presigned-post`) with a `content-length-range` condition, or a `PUT` URL (`@aws-sdk/s3-request-presigner`) with the file's size and type signed into it (`ContentLength` and `ContentType`, listed in `signableHeaders`). Check that your storage provider supports what you sign: not every S3-compatible service supports a presigned POST.

Either way, sign a URL only for a user who may upload, under a key your server chose, and when the form comes back, check that the key is one your server signed for that user. A type the URL requires is only the label the browser sends, never a check of what the file contains, so serve uploaded files from the storage's own domain, never your app's.

Until phone-number validation ships, validate a phone number as a string, with a length limit ahead of a pattern of your own. A pattern checks the number's shape only, not that the number exists or which country it belongs to:

```ts
phone: v.string().bail().max(32).regex(/^\+?[0-9 ()-]+$/u),
```

---

## Related

- [Rules reference](./rules.md) — every rule on every field type, including default messages and async-or-not.
- [Database rules](./database-rules.md) — `.unique()` and `.exists()` on string and number fields, checked against a table column.
- [Cross-field constraints](./cross-field.md) — `v.ref(...)`, `.when(...)`, and `.refine(...)`.
- [Messages and errors](./messages-and-errors.md) — customising failure messages, the `ErrorBag`, and bail mechanics.
- [PrototypeSafeJson](../utilities/prototype-safe-json.md) — the guard the framework runs over request input, for JSON you parse yourself.
- [Request size limits](../core-concepts/http/request-size-limits.md) — the body cap applied before any field is validated, beside the string ceiling and the item cap.
