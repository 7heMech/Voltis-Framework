# StringLeafWalker

`StringLeafWalker` applies a per-leaf function to every string value inside a nested plain-object / array structure, so "do X to every string in this body" is one line instead of a hand-rolled recursion:

```typescript
import { StringLeafWalker } from 'voltis/utilities';

const input = { name: '  Ada  ', tags: ['  admin  ', ''], meta: { bio: '  hi  ' } };

StringLeafWalker.walk(input, (leaf) => leaf.trim());
// { name: 'Ada', tags: ['admin', ''], meta: { bio: 'hi' } }
```

It exists because walking a parsed body to normalise its strings is fiddly to get right *and* dangerous to get wrong: you have to recurse arbitrarily nested objects and arrays, skip the things that must never be treated as records (a `File`, a `Date`, a class instance), and — the sharp one — never let a `__proto__` key arriving from `JSON.parse` reach `Object.prototype`'s setter. `StringLeafWalker` is that traversal done once, safely, as a reusable primitive. The framework's two built-in input transforms (`TrimStrings`, `ConvertEmptyStringsToNull`) are each a single leaf function over this one walk.

## The API

A single static method:

```typescript
StringLeafWalker.walk(
    value: unknown,
    transformLeaf: (leaf: string, key: string | null, path: readonly string[]) => unknown,
    options?: { skipProperty?: (propertyName: string) => boolean },
): unknown
```

- **`value`** — any parsed value: an object, an array, a scalar, or `null`. Nested objects and arrays are walked into to any depth: the walk keeps its own stack, so a deep structure cannot overflow the call stack, and its time grows with the structure's size alone.
- **`transformLeaf`** — called once for every string leaf reached, with the string and its key. Its return value replaces that leaf. It may return a non-string (`ConvertEmptyStringsToNull` returns `null` for `""`), so the leaf type can change. The key is the name of the object property the string is the value of. A string inside an array has the key of the property that holds the array, so every element of `tags: ["a", "b"]` has the key `tags`. A string that is the root value, or that sits in an array no property holds, has the key `null`. The third argument is the string's path: the names of the properties from the root down to it, the last of which is its key. An array's positions are not names, so the string in `{ user: { roles: ["admin"] } }` has the path `["user", "roles"]`, and a root string has an empty path. The path is one array the walk adds a name to as it enters a property and takes it off as it leaves, so it is valid during the call only: copy it (`[...path]`) to keep it. The function's type is exported as `StringLeafTransform`.
- **`options.skipProperty`** — asked once about each object property the walk reaches, by name. A property it answers `true` for is left as it is, with everything nested under it, and none of its strings is passed to `transformLeaf`. `TrimStrings` uses it to leave a password field, and everything nested under one, untrimmed, judging each field's name once however many strings it holds. The options' type is exported as `StringLeafWalkOptions`.
- **Returns** the root, transformed. For a container (object / array) that is the **same reference** you passed in, now mutated; for a bare string root it is the new value (strings are immutable, so there is nothing to mutate in place).

```typescript
StringLeafWalker.walk('hello', (leaf) => leaf.toUpperCase());   // 'HELLO'  — new value
StringLeafWalker.walk(42, (leaf) => leaf.trim());               // 42       — non-strings pass straight through
```

## Writing a transform with it

The walker's first-class use is a custom [input transform](../core-concepts/http/input-transforms.md): a per-string body normalisation becomes a one-liner, exactly like the built-ins.

```typescript
import type { InputTransform } from 'voltis/http';
import { StringLeafWalker } from 'voltis/utilities';

// Uppercases every string in the parsed body — the whole transform is one walk.
export class UppercaseStrings implements InputTransform
{
    public apply(input: unknown): unknown
    {
        return StringLeafWalker.walk(input, (leaf) => leaf.toUpperCase());
    }
}
```

Add the class to your kernel's `inputTransforms` list and it runs over every request body, before your handler. Reach for the walker whenever a transform is "do X to every string", one that leaves some fields alone included: `skipProperty` leaves a field and everything under it alone, as `TrimStrings` uses it to leave a password field as it was typed, and the key and the path say where each string sits. Reshape by hand only when the transform changes the structure itself (see [Writing your own transform](../core-concepts/http/input-transforms.md#writing-your-own-transform)).

## The safety contract

`walk` is deliberately conservative about what counts as a structure to recurse into, and careful about how it writes back:

- **Only plain objects and arrays are walked into.** A value whose prototype is `Object.prototype` or `null` (a literal, a `JSON.parse` result, an `Object.create(null)` record) is treated as a record; **everything else is returned untouched.** A `File` part, a `Date`, or any class instance is never walked into and never has its string-bearing fields rewritten — so a multipart file passes through intact.
- **Prototype-pollution safe.** `JSON.parse` can surface `__proto__`, `constructor`, or `prototype` as *own, enumerable* data keys while leaving the real prototype in place. Writing those back with a bare `record[key] = …` could hit `Object.prototype`'s setter and pollute every object in the process. The walker writes the dangerous keys with `Object.defineProperty` instead, so the own value is still transformed but the prototype is never touched. A malicious body can never reach `Object.prototype`.
- **Non-strings are left alone.** Numbers, booleans, `null`, `undefined`, `bigint` — only string leaves are passed to `transformLeaf`.
- **Each container once.** A container reached twice is transformed once, and a structure that holds itself is walked once, so the walk always ends.

## The one sharp edge: it mutates in place

`walk` transforms containers **in place** and returns the same root reference — it does not clone. This is exactly right for an input transform: the transform reshapes the freshly-parsed body before the framework freezes it and shares one immutable view through every accessor, so a single mutation is the cheapest correct behaviour and there is no second copy to drift out of sync.

The implication to keep in mind: **if you hand `walk` an object you still hold a reference to, you will see that object mutated.**

```typescript
const original = { name: '  Ada  ' };
const result = StringLeafWalker.walk(original, (leaf) => leaf.trim());

result === original;     // true  — same reference, mutated in place
original.name;           // 'Ada' — your original is changed too
```

If you need the source left intact, clone before walking (e.g. `structuredClone(original)`) and walk the copy.

## Where it is used

- **[Input transforms](../core-concepts/http/input-transforms.md)** — the built-in `TrimStrings` and `ConvertEmptyStringsToNull` are each one leaf function over `walk`, and a custom transform that is "do X to every string" should be too.
- **Any nested-structure string pass of your own** — normalising a parsed config tree, a decoded payload, or any plain object / array where every string needs the same treatment. The walker knows nothing about HTTP; it is just safe string-leaf arithmetic over a structure.

---

## Related

- [Input transforms](../core-concepts/http/input-transforms.md) — the canonical consumer; `TrimStrings` / `ConvertEmptyStringsToNull` are each one `walk` call, and a custom per-string transform should reach for the same primitive.
- [Result](./result.md) — another `voltis/utilities` primitive: typed success/failure returns for functions where failure is part of the API surface.
- [ByteSize](./byte-size.md) — the sibling value primitive: IEC binary units to plain byte counts for size settings.
- [BracketKeyExpander](./bracket-key-expander.md) — the closest sibling: where this walker *transforms* the leaves of a structure, the expander *builds* one from flat bracket-notation keys (they compose in the form-body path).
- [PromiseSettlement](./promise-settlement.md) — another `voltis/utilities` primitive: bounded waiting on a promise with leak-free timers.
- [PrototypeSafeJson](./prototype-safe-json.md) — the sibling boundary guard: prototype-safe JSON parsing and sanitising (own `__proto__` / `constructor.prototype` keys rejected or stripped).
- [PlainDataCodec](./plain-data-codec.md) — the sibling boundary primitive: what counts as plain data on its way into a JSON store and back, the rules job payloads, queued events and session values share.
