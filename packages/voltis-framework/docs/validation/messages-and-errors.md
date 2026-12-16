# Messages and errors

This page covers everything about validation output: how to customise failure messages, where errors live, the structure of the `ErrorBag`, and how the bail mechanics control short-circuiting.

---

## Default messages

Every rule ships a default English failure message. Most contain placeholder tokens that the framework substitutes at runtime — `:attribute` is universal, plus rule-specific tokens like `:min`, `:max`, `:reference`, `:size`, `:divisor`, etc.

Examples of default messages:

```
The :attribute field is required.
Must be at least :min characters.
Must be between :min and :max.
Must equal :reference.
Must deep-equal :reference.
Must be a valid email address.
```

`:attribute` resolves to the human-readable display name of the failing field. If the field has an `attributes()` override mapping its path to a display name, that name is used. Otherwise the field path is humanised (`accountType.companyName` → `account type company name`).

---

## Custom messages

There are two places to override the default message for a rule failure.

### `messages()` on `RequestValidation`

Returns a flat record mapping `<fieldPath>.<ruleName>` keys to custom messages:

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

Keys follow `<fieldPath>.<ruleName>`:

- `<fieldPath>` is the dot-notation path. Wildcards (`*`) match a single segment — see [Wildcard matching](#wildcard-matching).
- `<ruleName>` is the rule's `name` property (`required`, `min`, `email`, `equalTo`, `notEqualTo`, `deepEquals`, `notDeepEquals`, `after`, the [database rules'](./database-rules.md#messages) `unique` and `exists`, etc.). Built-in field-level errors use the names `required`, `null`, `type`, `custom`, `maxStringLength` and `maxBytes` (on string and password fields) for the framework-level string ceiling described in [Rules reference → StringField](./rules.md#framework-level-string-ceiling), `nulCharacter` (on string fields) for a [NUL character](./schemas-and-fields.md#vstring-allownulcharacter--a-nul-character), and (on `ArrayField` only) `maxArrayItems` for the framework-level item cap described in [Rules reference → ArrayField](./rules.md#framework-level-item-cap). A database rule's value check also reports under `type`.

Messages can include placeholder tokens — the framework substitutes them per failing rule.

### `.message(text)` chain method

For a single rule on a single field, the `.message(text)` chain method overrides the immediately-preceding rule's failure message:

```typescript
v.schema({
    slug: v.string().required().min(3).message('Slug must be at least :min characters long.'),
});
```

`.message(text)` applies to the **last rule pushed onto the field**. If you call it before any rule (e.g. on a fresh `v.string().message(...)`), it throws — there's no rule to override.

### Lookup order

When a rule fails, the framework picks the message in this order:

1. **`<fieldPath>.<ruleName>` override on the call-level `customMessages` map** (from `RequestValidation.messages()`), with wildcard matching.
2. **The chain-level override set by `.message(text)`** on the rule entry.
3. **The default English string returned by the rule itself.**

The first match wins. Placeholder substitution happens after the message template is picked.

---

## Placeholder substitution

Messages can contain `:placeholder` tokens that get replaced with values at format time. The substitution syntax is `:name` (colon-prefixed identifier).

### Universal placeholders

| Placeholder    | Resolves to                                                                                |
|----------------|--------------------------------------------------------------------------------------------|
| `:attribute`   | The display name of the failing field. Comes from `attributes()` override or auto-humanises the field path. |

### Rule-specific placeholders

Each rule exposes its own placeholders via a `placeholders()` method. Common ones:

| Token            | Where it appears                                                |
|------------------|-----------------------------------------------------------------|
| `:min`           | Length / value minimums, and the low end of `integer()`'s safe range, `-9007199254740991`, filled whichever of its checks fails. |
| `:max`           | Length / value maximums, and the high end of `integer()`'s safe range, `9007199254740991`, filled whichever of its checks fails. |
| `:size`          | Exact size/length checks.                                       |
| `:reference`     | Comparison rules — renders as a ref's path, a `Date`'s ISO string, a `RegExp`'s source-and-flags, the `JSON.stringify` form of a plain object or array (truncated at ~80 chars with `…`), or `String(value)` for primitives. Cyclic / `BigInt`-containing values fall back to `[object]`. |
| `:divisor`       | `multipleOf` rule.                                              |
| `:prefix`, `:suffix`, `:needle` | `startsWith`, `endsWith`, `contains`.            |
| `:values`        | `in` / `notIn` — renders as a comma-separated list.            |

Unknown placeholders are left untouched in the message (so a typo produces a visibly-broken message rather than a silently-empty one).

---

## Attributes (humanising field names)

The `attributes()` override on `RequestValidation` maps field paths to display names. Substituted into every `:attribute` token in messages — including built-in defaults like `"The :attribute field is required."`.

```typescript
public override attributes(): Record<string, string>
{
    return {
        startsAt: 'start date',
        endsAt:   'end date',
        accountType: 'account type',
    };
}
```

Without this override, `accountType` would humanise to `account type` automatically. Use the override when:

- The auto-humanised form is awkward (`emailAddress` → `email address`, which is fine; `dob` → `dob`, which is not).
- You want title casing or specific wording.
- You're internationalising display names manually (a first-party i18n layer is on the roadmap but not yet shipped).

The override applies to both built-in messages and any custom messages in `messages()` that reference `:attribute`. If a message doesn't contain `:attribute`, the override has no effect on it.

### Wildcards in `attributes()`

Like `messages()`, attribute keys support `*` segments:

```typescript
public override attributes(): Record<string, string>
{
    return {
        'attendees.*.email': 'attendee email',
    };
}
```

---

## The 422 response shape

When validation fails inside `request.validate(...)`, the framework throws `ValidationException` with the flat error shape from `ErrorBag.all()`. The `DefaultExceptionHandler` renders it as `422 Unprocessable Entity`, with this JSON body for a request that wants JSON, and otherwise an HTML error page listing the same fields and messages ([Negotiated rendering](../core-concepts/exception-handling.md#negotiated-rendering-json-vs-html)):

```json
{
    "code": "validation_failed",
    "message": "422 The given data was invalid.",
    "errors": {
        "email":      ["The email field is required."],
        "tags.0":     ["Must be at least 2 characters."],
        "tags.1":     ["Must be at least 2 characters."]
    }
}
```

Keys are concrete dot-notation paths (array items use indices, never `*`). Multiple errors per field arrive as a string array.

The `code` field is stable (`"validation_failed"`) so API clients can branch on it without parsing the message.

---

## The `ErrorBag`

`ErrorBag` is the framework's structured error container. Every validation run produces one. Userland sees it when consuming a non-throwing result:

```typescript
const result = await schema.validateWithoutThrow(data);

if (!result.success)
{
    result.errors.first();   // Record<string, string>     — one message per field
    result.errors.all();     // Record<string, string[]>   — every message per field
    result.errors.nested();  // NestedErrors               — fully nested object
    result.errors.has('email');                  // boolean — exact path match
    result.errors.hasErrorAtOrUnder('events');   // boolean — exact OR any descendant
    result.errors.isEmpty();                     // boolean
    result.errors.count();                       // total number of messages across all fields
}
```

To send a form back to its page with its errors, hand the bag to a redirect: `context.redirect.withErrors(result.errors)` flashes it for the next request, which reads it with `context.session.errors()` ([Flash data and redirects](../session/flash-data-and-redirects.md#a-form-round-trip)).

`hasErrorAtOrUnder(path)` is the right primitive when you need to know whether *anywhere* under a subtree carries errors — e.g. "did anything in `events` fail?" matches the exact path `events` AND descendants like `events.0`, `events.0.attendees.0.email`, etc. It iterates the underlying error map directly and short-circuits on the first match, so it's allocation-free and the typical "no errors yet" case settles in O(1).

### `all()` and `first()` — flat views

These return flat objects keyed by dot-notation field path:

```typescript
result.errors.all();
// {
//   "email":  ["The email field is required.", "Must be a valid email address."],
//   "tags.0": ["Must be at least 2 characters."],
//   "":       ["At least one contact method is required."]  // schema-root refinement
// }

result.errors.first();
// {
//   "email":  "The email field is required.",
//   "tags.0": "Must be at least 2 characters.",
//   "":       "At least one contact method is required."
// }
```

`first()` returns one message per field (the first one added). `all()` returns every message per field as an array.

The `all()` shape is what `ValidationException.errors` carries — it's the response body's `errors` map.

### `nested()` — structured view

For frontends that render nested forms, the nested view turns dot-notation paths into a tree:

```typescript
result.errors.nested();
// {
//   address: {
//     line1:    ["Line 1 is required."],
//     postcode: ["Must be a valid UK postcode."]
//   },
//   tags: {
//     "0": ["Must be at least 2 characters."],
//     "1": ["Must be at least 2 characters."]
//   }
// }
```

This is the shape most frontend frameworks actually want for displaying inline field errors.

#### The `_errors` reserved key

When the same path is **both a leaf and a prefix** — e.g. there's an error attached to `address` itself AND errors inside `address.line1` — the leaf's messages are placed under a reserved `_errors` key inside the prefix's inner object:

```typescript
bag.add('address',       'Whole-shape error on the address.');
bag.add('address.line1', 'Line 1 is required.');

bag.nested();
// {
//   address: {
//     _errors: ["Whole-shape error on the address."],
//     line1:   ["Line 1 is required."]
//   }
// }
```

Frontend code that renders nested errors should look for `_errors` to display parent-level messages alongside the children. The reserved key only appears when this leaf-and-prefix collision actually occurs — the common case stays flat.

This convention only affects `nested()`. The `all()` and `first()` views read straight from the internal Map and don't use the reserved key.

---

## Wildcard matching

Custom-message keys support `*` segments for matching array indices (or any single segment).

### Pattern

`tags.*.name.required` matches `tags.0.name.required`, `tags.1.name.required`, `tags.42.name.required`, but does NOT match `tags.0.name` or `tags.0.nested.name` — `*` spans exactly one segment.

### Lookup order

When the framework looks up a message for a failing rule at concrete path `tags.1.name.required`:

1. **Exact match first**: check `customMessages['tags.1.name.required']`.
2. **Wildcard fallback**: walk every key in `customMessages` that contains a `*`, test if it matches the concrete path, return the first hit.

The check happens at message-lookup time, not at schema-build time — so messages with wildcards work without any registration.

### Where wildcards apply

- `messages()` keys on `RequestValidation`.
- `attributes()` keys on `RequestValidation`.
- Schema-local messages: `v.schema(shape, messagesMap, attributesMap)`.

---

## Bail mechanics

By default, every rule on every field runs and every failure accumulates. Two opt-in mechanisms short-circuit validation.

### `.bail()` — positional, per-field

`.bail()` is a chain method on every field validator. It is **scoped to the field it's called on** — sibling fields in the same schema continue to validate normally. Use `.bailOnFirstError()` (below) if you want to stop the whole schema after the first failure.

Its **position in the chain matters**: every rule pushed AFTER `.bail()` short-circuits the field on first failure. Rules pushed BEFORE `.bail()` always run and collect errors normally.

```typescript
// `required` runs normally. If `min(2)` fails, `email()` doesn't run.
v.string().required().bail().min(2).email();

// Every rule from `required` onward bails on first failure.
v.string().bail().required().min(2).email();

// No bail at all — every rule runs, every failure accumulates.
v.string().required().min(2).email();
```

A field-level `.bail()` only affects the rules on that one field — every other field in the schema is still validated and its errors still collected:

```typescript
// Illustrative — assumes the users table from Declaring tables
v.schema({
    email: v.string().bail().email().unique(users.email), // an invalid email never reaches unique()
    name:  v.string().min(3),                              // still runs regardless
});
```

`.bail()` goes **before** the rule whose failure should stop the chain: in `v.string().email().bail().unique(users.email)`, `email()` sits ahead of the bail point, so a failed `email()` does not stop `unique()`, and its query runs anyway. Put `.bail()` first and a [database rule](./database-rules.md#put-bail-first) last, so an invalid value never costs a query.

`.bail()` only affects the rules array. The earlier presence / null / type checks already short-circuit on failure regardless (a field that's missing or the wrong type can't have its other rules meaningfully run).

### `.bailOnFirstError()` — schema-level

`.bailOnFirstError()` is a chain method on `SchemaValidator`. When set, the schema stops validating remaining fields after the first field that produces any error.

```typescript
const schema = v.schema({
    name:  v.string().required(),
    email: v.string().required(),
    age:   v.number().required(),
}).bailOnFirstError();
// If `name` fails, `email` and `age` are never validated.
```

When a schema is nested inside another, its `.bailOnFirstError()` is scoped to its own field walk — a failure inside the nested schema doesn't prevent siblings in the outer schema from being validated.

### Bail vs refinements

Neither `.bail()` nor `.bailOnFirstError()` affect `.refine(...)` execution:

- `.bail()` controls per-rule short-circuiting within a single field.
- `.bailOnFirstError()` controls per-field short-circuiting at the schema level.
- Refinements are a separate phase that runs only when all field validations succeed, so the bail mechanics don't apply.

If any field fails (regardless of bail mode), refinements don't run — you only see the per-field errors.

---

## `ValidationResult` — the discriminated union

`v.validateWithoutThrow(...)` and `schema.validateWithoutThrow(...)` return a `ValidationResult<TypedData>`:

```typescript
export type ValidationSuccess<DataType> = {
    readonly success: true;
    readonly data: DataType;
};

export type ValidationFailureResult = {
    readonly success: false;
    readonly errors: ErrorBag;
};

export type ValidationResult<DataType> = ValidationSuccess<DataType> | ValidationFailureResult;
```

Narrow with `result.success`:

```typescript
const result = await schema.validateWithoutThrow(input);

if (result.success)
{
    result.data;     // typed
}
else
{
    result.errors;   // ErrorBag
}
```

The discriminator is the literal `success: true | false` field — TypeScript narrows the rest of the type automatically.

---

## Typed error access

The validation module exports type-level helpers that mirror the runtime `ErrorBag` shape but with typed keys — useful for cross-side TS sharing (a frontend hook consuming a 422 response) and for typed access on the server when reading the bag directly.

```typescript
// Illustrative — assumes a `schema` and a `CreateEventRequest` declared elsewhere
import type { InferErrors, InferRequestErrors, SchemaErrorPath } from 'voltis/validation';

// From a schema directly:
type Errors = InferErrors<typeof schema['shape']>;

// From a RequestValidation subclass:
type RequestErrors = InferRequestErrors<typeof CreateEventRequest>;

// The path union alone, useful for narrowing helpers:
type Paths = SchemaErrorPath<typeof schema['shape']>;
// 'title' | 'endsAt' | 'tags' | `tags.${number}` | '' | ...
```

Each type walks the schema shape and produces a `Partial<Record<...>>` over every path an error can land at:

- Top-level fields → `'title'`, `'endsAt'`, etc.
- Nested schemas → both the schema's own path (`'address'` for type errors on the object as a whole) AND every inner field path (`'address.line1'`).
- Arrays → the array's own path (`'tags'` for array-level rules) AND `\`${name}.${number}\`` for per-item errors.
- The schema root → `''` for `.refine(...)` failures with no explicit `field`.

Typical usage today is an `as` cast against the runtime `ErrorBag.all()` return:

```typescript
const result = await schema.validateWithoutThrow(data);

if (!result.success)
{
    const errors = result.errors.all() as InferErrors<typeof schema['shape']>;
    errors.title;          // typed: string[] | undefined
    errors['tags.0'];      // typed
    errors[''];            // typed — root-refinement key
}
```

A planned follow-up will parameterise `ErrorBag` itself so the cast isn't needed, but the type shape is stable now and safe to depend on from client code.

**Known limitation**: refinements that emit at an explicit `field` whose value doesn't match an existing schema field (an arbitrary derived key) won't be in the typed union. Stick to existing field paths when configuring `.refine({ field, message })` if you want the types to stay tight.

---

## Translations and i18n

A first-party i18n layer is on the roadmap but not yet prioritised — it'll be added once there's clear demand for it. For now, messages are plain English strings with placeholder substitution.

If you need locale switching in the meantime, do the lookup yourself in `RequestValidation.messages()`:

```typescript
public override messages(): Record<string, string>
{
    const locale = this.detectLocale();   // your own method
    return {
        'email.required': messages[locale].emailRequired,
        // ...
    };
}
```

This approach gives you full control today without forcing a layer on apps that don't need one. When the first-party layer lands, this pattern will keep working as the manual escape hatch.

---

## Related

- [Rules reference](./rules.md) — each rule's default message and its placeholders.
- [Flash data and redirects](../session/flash-data-and-redirects.md) — sending an `ErrorBag` back to a form with `withErrors()`, and reading it with `errors()`.
- [Cross-field constraints](./cross-field.md) — the `:reference` placeholder, and refinements that report at a field.
- [Form requests](./form-requests.md) — `messages()` and `attributes()` on a request class.
- [Schemas and fields](./schemas-and-fields.md) — the fields whose failures the messages describe.
