# Cross-field constraints

Some validation rules depend on more than one field. "Password must match the confirmation field." "End date must be after start date." "Maximum must be greater than minimum." Voltis ships three mechanisms for these, in order of preference:

1. **`v.ref(path)`** — for comparing two specific fields. The primary mechanism, covers ~90% of cross-field needs.
2. **`.when(path, spec)`** — for conditionally applying rules based on another field's value.
3. **`.refine(predicate, failure)`** — last-resort escape hatch for whole-shape predicates that can't be expressed as a per-field comparison.

The rule of thumb: **if it's a comparison between two specific fields, use `v.ref()`. If it's an assertion about the shape of the whole object, use `.refine()`.**

---

## `v.ref(path)` — field references

`v.ref(path)` returns a reference value that any comparison-style rule accepts in place of a literal. At validation time the rule resolves the reference against the root data and runs the comparison.

```typescript
import { v } from 'voltis/validation';

v.schema({
    password:             v.string().required().min(8),
    passwordConfirmation: v.string().required().equalTo(v.ref('password')),

    startDate: v.localDate().required(),
    endDate:   v.localDate().required().after(v.ref('startDate')),

    min: v.number().required(),
    max: v.number().required().greaterThan(v.ref('min')),
});
```

### Rules that accept refs

Every comparison-style rule accepts `T | FieldReference<T>` for its operand:

| Rule type          | Methods                                                                                                                  |
|--------------------|--------------------------------------------------------------------------------------------------------------------------|
| Universal          | `equalTo`, `notEqualTo`, `deepEquals`, `notDeepEquals`                                                                   |
| Number             | `min`, `max`, `between` (both bounds), `greaterThan`, `lessThan`, `greaterThanOrEqual`, `lessThanOrEqual`                |
| DateTime           | `after`, `before`, `afterOrEqual`, `beforeOrEqual`, `between` (both bounds) — on every datetime validator (`v.instant()`, `v.localDate()`, `v.localTime()`, `v.localDateTime()`, `v.zonedDateTime()`, `v.duration()`) |

Length rules on `StringField` and `ArrayField` (`.min(n)`, `.max(n)`) accept only literal numbers — they don't accept refs in this release.

#### Structural comparison: `.deepEquals(...)` and `.notDeepEquals(...)`

`.equalTo` uses `===` (and `Date.getTime()` for `Date`s), so two distinct objects with identical content compare as **not equal**. That's almost never what you want when one of the operands is an object, array, `Map`, `Set`, or any other reference type. The deep counterparts compare structurally:

```typescript
v.schema({
    original: v.schema({
        title:   v.string().required(),
        attendees: v.array(v.string()).required(),
    }),
    // "Did the user actually change anything?" — fails if the
    // proposed payload is structurally identical to the original.
    proposed: v.schema({
        title:     v.string().required(),
        attendees: v.array(v.string()).required(),
    }).notDeepEquals(v.ref('original')),
});
```

The comparison handles plain objects, arrays, `Date`, `Map`, `Set`, `RegExp`, typed arrays (`Uint8Array`, `Buffer`, etc.), cycles, and `NaN` natively. By default it runs in **non-strict** mode — `{a:1}` and `{a:1, b:undefined}` are equal, and a class instance compares equal to a plain object literal with the same own properties.

Pass `{ strict: true }` to opt into **strict** mode, where `undefined` keys count, sparse vs. dense arrays differ, and class instances are unequal to plain object literals:

```typescript
v.schema({
    snapshot: v.schema({...}).deepEquals(v.ref('storedSnapshot'), { strict: true }),
    //                                                            ^^^^^^^^^^^^^^
    //   `undefined` keys count, sparse vs. dense arrays differ,
    //   class instances are unequal to plain object literals.
});
```

When the reference resolves to `undefined`/`null` (e.g. the referenced field is absent), `.deepEquals` fails with the same `Cannot compare to :reference because it is not provided.` message used by `.equalTo`. `.notDeepEquals` passes in the same situation — there is no value to collide with — matching the asymmetry of `.notEqualTo`.

### Path resolution

The `path` is dot-notation against the root data, not relative to the current field's scope. Inside a nested schema or array item, `v.ref('startsAt')` still resolves from the top-level payload.

```typescript
v.schema({
    minBudget: v.number().required(),
    maxBudget: v.number().required(),
    items: v.array({
        name: v.string().required(),
        // `minBudget` and `maxBudget` resolve from the ROOT, not from the item.
        cost: v.number().required().between(v.ref('minBudget'), v.ref('maxBudget')),
    }),
});
```

The reference walks the root object by splitting the path on dots, so `v.ref('user.profile.id')` works the same way. If the path resolves to `undefined` or `null` (e.g. because the referenced field is missing), the comparison rule returns a clear failure message:

```
Cannot compare to :reference because it is not provided.
```

### `:reference` placeholder in messages

Refs render as their `path` in default error messages via the `:reference` placeholder, so failures read naturally:

| Rule                                       | Default message                       | Renders as                            |
|--------------------------------------------|---------------------------------------|---------------------------------------|
| `.equalTo(v.ref('password'))`              | `Must equal :reference.`              | `Must equal password.`                |
| `.after(v.ref('startDate'))`               | `Must be after :reference.`           | `Must be after startDate.`            |
| `.greaterThan(v.ref('min'))`               | `Must be greater than :reference.`    | `Must be greater than min.`           |

When you supply a literal value instead of a ref, the placeholder renders the value:

```typescript
v.number().required().greaterThan(0);                          // → "Must be greater than 0."
v.schema({...}).deepEquals({ theme: 'dark' });                 // → 'Must deep-equal {"theme":"dark"}.'
v.string().required().matches(/^[a-z]+$/i);                    // → "Must match /^[a-z]+$/i."
```

Objects and arrays are rendered as their `JSON.stringify` form, truncated at ~80 characters with an `…` suffix to keep the message on one line. Cyclic structures and `BigInt`-containing values fall back to `[object]` rather than throwing. If the JSON form is too noisy for your error UI, override the message via `.message(text)` or a `<fieldPath>.<ruleName>` entry on `messages()`.

Custom messages can re-use `:reference` (or just write the field name directly):

```typescript
// In RequestValidation.messages():
'passwordConfirmation.equalTo': 'Passwords do not match.',
'endDate.after':           'The end date must be after :reference.',
```

### Type safety

Refs are type-erased in this release: `v.ref('password')` returns `FieldReference<unknown>`, and rules accept `T | FieldReference<unknown>` without enforcing that the ref's target type matches `T`. The runtime resolution is what determines compatibility — if the resolved value is the wrong type, the comparison produces a sensible failure message.

A typed-ref API (where `v.ref('password')` knows it points to a `string` field from the surrounding schema) is on the roadmap once the schema-typing patterns settle.

---

## `.when(path, spec)` — conditional fields

`.when()` applies different rules to a field based on another field's value. The chain method takes a dependency path and a spec with `is` / `then` / `otherwise`.

A branch that changes whether the field is required — `optional()` on a required field, `required()` on an optional one — changes the field's type, which `.when()`'s types do not follow yet, so that branch's result is cast with `as never`. The field validates as the branch returns it; typed conditional optionality is *Not yet implemented* ([Type inference and `.when()`](#type-inference-and-when)). A branch that only adds rules needs no cast:

```typescript
import { v } from 'voltis/validation';

const schema = v.schema({
    accountType: v.enum(['personal', 'business'] as const),
    // Required for a business account, optional otherwise.
    companyName: v.string().when('accountType', {
        is: 'business',
        then: function(field) { return field.max(255); },
        otherwise: function(field) { return field.optional() as never; },
    }),
    // Optional unless the account is a business one.
    vatNumber: v.string().optional().when('accountType', {
        is: function(value) { return value === 'business'; },
        then: function(field) { return field.required().matches(/^[A-Z]{2}[0-9]+$/) as never; },
    }),
});
```

### The spec shape

```typescript
type WhenSpec<FieldType, DependencyValue = unknown> = {
    is: DependencyValue | ((value: DependencyValue) => boolean);
    then(field: FieldType): FieldType;
    otherwise?(field: FieldType): FieldType;
};
```

| Property      | Behaviour                                                                                          |
|---------------|----------------------------------------------------------------------------------------------------|
| `is`          | Either a literal value compared with `===` against the dependency's value, OR a predicate function that takes the dependency's value and returns a boolean. |
| `then`        | Callback that receives a clone of the field and returns the modified field. Runs when `is` matches. |
| `otherwise`   | Optional symmetric branch when `is` doesn't match. When omitted, the field keeps whatever rules were set before `.when(...)`. |

### Chain semantics

`.when(...)` records the spec on the field; at validation time the field clones itself, applies `then` or `otherwise`, and runs the resulting field. Multiple `.when(...)` calls compose left-to-right — each one wraps the result of the previous.

Rules pushed BEFORE `.when(...)` are inherited by the cloned field. The `then` / `otherwise` callbacks add to that base, not replace it:

```typescript
v.string().min(2).when('accountType', {
    is: 'business',
    then: function(field) { return field.required().max(255); },
});
// On `accountType === 'business'`: requires the field, min 2, max 255.
// Otherwise: just min 2.
```

### Type inference and `.when()`

In this release `.when(...)` does NOT change the inferred output type. The field's TypeScript shape is fixed at chain time; the conditional behaviour only affects runtime rule selection. If you need a field that's typed as optional only when another field has a specific value, declare it as `.optional()` on the type level and use `.when()` for the runtime gate, casting the branch that calls `required()` as shown above.

Tighter type narrowing for conditional fields, and branches typed to change a field's optionality, are *Not yet implemented*.

---

## `.refine(predicate, failure)` — last-resort escape hatch

`.refine()` is the **escape hatch** for whole-shape constraints that can't be expressed as a comparison between two specific fields. Reach for `v.ref()` first; reach for `.refine()` only when the predicate genuinely needs the whole object in scope.

Canonical use cases:

- "At least one of these fields must be provided" — `email`, `phone`, `slack`.
- A predicate that depends on three or more fields together.
- A predicate that depends on a computed property of the whole payload (sum of an array, count of populated keys, etc.).

### Syntax

```typescript
.refine(
    function(data) { return data.email || data.phone || data.slack; },
    { message: 'At least one contact method is required.' }
);
```

The full signature:

```typescript
refine(
    predicate: (data: InferSchema<Shape>) => boolean | Promise<boolean>,
    failure: { field?: string; message: string }
): this;
```

| Property      | Behaviour                                                                                       |
|---------------|-------------------------------------------------------------------------------------------------|
| `predicate`   | Receives the typed validated payload. Returns `true` (or resolves to `true`) when the constraint holds. Sync or async. |
| `failure.field` | Optional dot-notation path to attach the error to. When omitted, the error attaches at the schema root (the empty string `""`). |
| `failure.message` | The error message. Supports `:placeholder` substitution.                                    |

### When refines run

Refinements run **only when every individual field validates successfully** — the predicate sees the typed validated payload, never a partial one. If any field fails, refines don't fire and you get only the per-field errors.

Multiple `.refine(...)` calls stack and run in registration order. They never short-circuit one another — every predicate runs so the user sees all cross-field errors at once. The `.bail()` / `.bailOnFirstError()` mechanics don't apply to refinements.

### Example: at least one contact method

```typescript
const schema = v.schema({
    email: v.string().optional().email(),
    phone: v.string().optional(),
    slack: v.string().optional(),
})
    .refine(
        function(data) { return Boolean(data.email || data.phone || data.slack); },
        { message: 'At least one contact method is required.' }
    );
```

Failure on `{}`, as the 422 body a request that wants JSON gets:

```json
{ "code": "validation_failed", "message": "422 The given data was invalid.", "errors": { "": ["At least one contact method is required."] } }
```

### Example: targeting a specific field

```typescript
.refine(
    function(data) { return !(data.startTime && data.endTime && data.startTime > data.endTime); },
    { field: 'endTime', message: 'End time must be after start time.' }
);
```

Note: this specific case is more naturally expressed with `v.ref('startTime')` on `endTime`:

```typescript
v.schema({
    startTime: v.instant().required(),
    endTime:   v.instant().required().after(v.ref('startTime')),
});
```

Use `.refine(...)` only when the per-field comparison approach can't express the constraint.

### Async refinements

`.refine(...)` accepts an async predicate:

```typescript
.refine(
    async function(data) {
        const exists = await myService.hasReservation(data.userId, data.slot);
        return !exists;
    },
    { field: 'slot', message: 'This time slot is already reserved.' }
);
```

Cross-field async checks more naturally live as custom named rules (`.rule('uniqueReservation', { ... })`) when they need DI-injected services — see [Custom rules](./custom-rules.md). Reach for async refinements only when the predicate genuinely needs multiple fields at once.

### Throws inside refinements

A predicate that throws synchronously, or returns a rejected Promise, is treated **the same as a `false` return** — the refinement is recorded as failed at the configured `field` path with the configured `message`, and the next refinement still runs. Userland doesn't need to wrap predicates in defensive `try/catch`:

```typescript
.refine(
    async function(data) {
        // If the service call rejects, the framework treats it as a
        // refinement failure and surfaces the message below at the
        // `slot` path — no unhandled rejection escapes the validation
        // pipeline.
        const exists = await myService.hasReservation(data.userId, data.slot);
        return !exists;
    },
    { field: 'slot', message: 'This time slot is already reserved.' }
);
```

The thrown error itself is intentionally swallowed (it isn't included in the response body) so internal stack traces or downstream service messages can't leak through validation responses on a public API. If you need to surface a different message for a service-level failure vs a "constraint not met" case, branch inside your predicate and either return `false` or throw a sentinel that you catch yourself.

---

## Array wildcards

Errors from inside array items emit at indexed paths (`tags.0.name`, `tags.1.name`, etc.). To target every index with one custom message, use `*` as the path segment:

```typescript
public override messages(): Record<string, string>
{
    return {
        'tags.*.min':              'Each tag must be at least :min characters long.',
        'attendees.*.email.email': 'Every attendee needs a valid email address.',
    };
}
```

`*` matches a single path segment. `tags.*` matches `tags.0`, `tags.1`, etc., but does NOT match `tags.0.name` (the wildcard doesn't span multiple segments).

The wildcard convention applies to:

- `messages()` keys in a `RequestValidation`
- `attributes()` keys in a `RequestValidation`
- Schema-local messages passed to `v.schema(shape, messages, attributes)`

The framework checks exact-path matches first, then walks any wildcard keys for the first match. See [Messages and errors](./messages-and-errors.md#wildcard-matching) for the full lookup order.

---

## Related

- [Schemas and fields](./schemas-and-fields.md) — the field types `v.ref()`, `.when()` and `.refine()` attach to.
- [Rules reference](./rules.md) — every rule, the comparison rules that take a `v.ref()` among them.
- [Messages and errors](./messages-and-errors.md) — custom messages, the `:reference` placeholder and the wildcard lookup order.
- [Form requests](./form-requests.md) — declaring a schema with cross-field rules on a request class.
