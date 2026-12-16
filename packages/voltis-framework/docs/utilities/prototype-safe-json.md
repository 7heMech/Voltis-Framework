# PrototypeSafeJson

`PrototypeSafeJson` is the framework's one answer to JSON prototype pollution: a drop-in `JSON.parse` for untrusted text, and a sanitiser for structures some other library already parsed. It removes or rejects the two shapes that turn plain data into an attack — before the value can travel anywhere.

```typescript
// Illustrative — assumes rawText, JSON text from outside the process
import { PrototypeSafeJson } from 'voltis/utilities';

// Reject (the default): dangerous input fails loud.
const settings = PrototypeSafeJson.parse<Record<string, unknown>>(rawText);

// Strip: keep the value readable, remove the vectors.
const document = PrototypeSafeJson.parse(rawText, { dangerousKeys: 'strip' });
```

---

## The hazard, precisely

`JSON.parse('{"__proto__": {"isAdmin": true}}')` returns an object with an **own** `__proto__` data property. That property is inert on its own — the danger is that it *exists*: the moment any later code merges the value with `[[Set]]` semantics, the trap fires.

```typescript
// Illustrative — the detonation, in code you may not even own:
const parsed = JSON.parse('{"__proto__": {"isAdmin": true}}');

deepMerge(defaults, parsed);   // a naive recursive merge…
({} as any).isAdmin;           // → true — Object.prototype is polluted
```

The second vector is a `constructor` key whose object value owns a `prototype` key — the same escalation through `target.constructor.prototype` in recursive merges.

Because the detonation happens **later**, in whatever innocent `Object.assign` or deep-merge the value eventually meets, no amount of careful reading protects you. The only complete protection is refusing or removing the key at the boundary where the JSON enters — which is exactly what this utility does. (Rebuilding values with null prototypes was considered and rejected: it protects reads inside the rebuilt graph but leaves the own key armed for the next merge.)

---

## The two actions

| Action | Behaviour | Reach for it when |
|---|---|---|
| `'reject'` (default) | Throws `DangerousJsonKeyError` naming the key and its path | Inbound, live input — a request body, a webhook, a file. The sender is present; fail loud and let the transport answer (an HTTP layer maps it to a 400). |
| `'strip'` | Deletes the dangerous key, keeps everything else | Stored data that must stay readable — a database column, a cache. A planted document must not be able to break reads, and with the vectors removed there is nothing left to detonate. |

Only the genuinely dangerous shapes are acted on. An innocent `"constructor": "CalendarEvent"` string, a `constructor` object *without* `prototype`, or a standalone `"prototype"` key are ordinary data and pass untouched.

---

## `parse(jsonText, options?)`

`JSON.parse` plus the guard, in one call:

```typescript
// Illustrative — assumes untrustedText, JSON text from outside the process
import { DangerousJsonKeyError, PrototypeSafeJson } from 'voltis/utilities';

try
{
    const payload = PrototypeSafeJson.parse<Record<string, unknown>>(untrustedText);
}
catch (error)
{
    if (error instanceof DangerousJsonKeyError)
    {
        // error.keyName → "__proto__" or "constructor"
        // error.jsonPath → e.g. "$.settings"
    }
}
```

With `'strip'`, the same class of input parses instead of throwing — the dangerous keys are deleted and everything else survives:

```typescript
const document = PrototypeSafeJson.parse<Record<string, unknown>>(
    '{"__proto__": {"polluted": true}, "keep": 1}',
    { dangerousKeys: 'strip' }
);

// → { keep: 1 } — the vector is removed, the rest of the document is intact
Object.hasOwn(document, '__proto__');   // → false
document['keep'];                       // → 1
```

A strip is silent by design — no error, no marker — because it exists for reads that must succeed (a stored row, a cache hit), where the caller's next step is the same either way. When you need to *know* the input was hostile, use the default and catch.

The type parameter is a typed lens over an honestly-`unknown` default, exactly like `request.json()` — parsing asserts nothing about shape.

---

## `sanitise(value, options?)`

For structures a third-party library already parsed — the guard without the parse:

```typescript
const rows = thirdPartyParser(rawText);

PrototypeSafeJson.sanitise(rows, { dangerousKeys: 'strip' });
```

`sanitise` walks **in place** and returns the same reference. It carries a cycle guard, so non-JSON object graphs (self-referencing structures) settle instead of walking forever, and it keeps its own stack rather than calling itself, so a document nested deeper than the call stack allows, which `JSON.parse` reads, is sanitised like any other.

One refusal survives even under `strip`: a dangerous key on a **frozen or sealed** carrier cannot be deleted, and handing the value back still armed would silently break the guarantee this class exists to give — freezing the *source* defuses nothing, because a polluting merge reads the source and writes the target. So `sanitise` throws `UnremovableJsonKeyError` (a `DangerousJsonKeyError` subclass, also exported from `voltis/utilities`) naming the key and its path. Sanitise a mutable copy (`structuredClone(value)`) when a third-party parser freezes its output. `parse()` can never hit this — `JSON.parse` output is always fresh and fully configurable.

---

## Where the framework already uses it

The Database module's `json` / `jsonb` column parsers — and the delegated element parsing of `json[]` / `jsonb[]` — run every read through the guard with `strip`: jsonb columns hold user-submitted documents by design, so a stored document simply arrives with the vectors removed, and a planted one can never make its row unreadable. See [Values and types](../database/values-and-types.md#the-postgres-type-map).

The HTTP layer runs every view of a request's input through the guard with `reject`: the parsed JSON body, and the form body and query string once their bracket keys are expanded. A refusal is answered with `400 unsafe_input_key`, before any input transform, handler or validation sees the input. See [Input expansion — A key that could change a prototype](../core-concepts/http/input-expansion.md#a-key-that-could-change-a-prototype-400-unsafe_input_key).

New modules that parse untrusted JSON should reach for this class rather than bare `JSON.parse` — one guard, one set of semantics, one test surface.

---

## Related

- [Values and types](../database/values-and-types.md#the-postgres-type-map) — the first adopter: what `json` / `jsonb` columns arrive as, including the strip behaviour.
- [Input expansion — A key that could change a prototype](../core-concepts/http/input-expansion.md#a-key-that-could-change-a-prototype-400-unsafe_input_key) — the request bodies and query strings the HTTP layer refuses with this guard.
- [ORM — Safety](../database/orm/safety.md) — how the ORM strips a stored document's `__proto__` keys when it parses a cell, and keeps such a key a plain key in the copies it takes.
- [BracketKeyExpander](./bracket-key-expander.md) — the sibling boundary guard: prototype-safe expansion of bracket-notation keys in form input.
- [StringLeafWalker](./string-leaf-walker.md) — the sibling structure primitive: prototype-safe per-leaf transforms over nested values.
- [Result](./result.md) — another `voltis/utilities` primitive: typed success/failure returns for functions where failure is part of the API surface.
- [ByteSize](./byte-size.md) — the sibling value primitive: IEC binary units to plain byte counts.
- [PromiseSettlement](./promise-settlement.md) — another `voltis/utilities` primitive: bounded waiting on a promise.
- [PlainDataCodec](./plain-data-codec.md) — the sibling boundary primitive: what counts as plain data on its way into a JSON store and back, the rules job payloads, queued events and session values share.
