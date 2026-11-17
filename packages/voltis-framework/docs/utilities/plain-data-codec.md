# PlainDataCodec

`PlainDataCodec` is the boundary data crosses on its way into a JSON store and back: a queue, a session, a cache, a `jsonb` column. It decides what counts as **plain data**, and refuses, naming where and why, anything a store could not hold or would hand back changed.

```typescript
// Illustrative — storing a value in a JSON store of your own
import { PlainDataCodec } from 'voltis/utilities';

const stored = PlainDataCodec.encode({ userId: 42, tags: ['new', 'beta'] });   // plain data, ready for the store
const restored = PlainDataCodec.decode(stored);                                // read back, prototype-safely
```

The framework's job payloads, queued events and session values all follow these rules, so a value that one of them refuses is refused for the same reason by the others.

---

## Why a boundary

`JSON.stringify` never complains. It turns a `Date` into a string, drops `undefined` and a function, turns `NaN` into `null`, and turns a `Map` into an empty object. Each of those surfaces later, as a value that comes back different from what was stored: a job that reads its payload on another server an hour later, a session read on the next request.

`encode()` refuses all of them at the call, with the path to the offending part, so the mistake shows where it was made.

---

## What plain data is

- `null`, booleans, finite numbers and strings;
- arrays of plain data, with no holes and nothing beside their elements;
- plain objects of plain data: objects whose prototype is `Object.prototype` or none.

Two changes on the way back are harmless, and allowed:

- **`-0` comes back as `0`.**
- **An object's keys come back in sorted order,** at every depth, so data reads back in one order whatever stored it: a `jsonb` column reorders keys, while an in-memory store keeps them as written. Keys that read as array indexes, such as `"2"` and `"10"`, still come first, in numeric order, since a JavaScript object always orders them so.

A module's own classes can travel too, through an [extension](#extensions).

---

## `encode(value, options?)`

Encodes `value` as plain data, or throws `PlainDataError`. The result is a value, not JSON text, since text bound to a `jsonb` column would be stored as a JSON string.

```typescript
// Illustrative
import { PlainDataCodec, PlainDataError } from 'voltis/utilities';

try
{
    PlainDataCodec.encode({ user: { tags: ['a', undefined] } }, { rootPath: 'payload' });
}
catch (error)
{
    if (error instanceof PlainDataError)
    {
        error.path;     // 'payload.user.tags[1]'
        error.reason;   // 'undefined'
        error.message;  // 'payload.user.tags[1] is not plain data: it is undefined. Leave the key out, or use null.'
    }
}
```

| Option | Default | What it is |
|---|---|---|
| `rootPath` | `'value'` | What every path in a refusal starts with, such as `payload` in `payload.user.tags[1]` |
| `extensions` | none | The extensions asked about each object, in order |

`encodeOwnProperties(object, options?)` encodes an object's own properties as a plain object's would be, whatever its class: for an object whose class is carried some other way, such as an event queued for a listener.

---

## `decode(value, options?)`

Decodes what `encode()` gave, or throws `PlainDataError`. It takes parsed data, since a `jsonb` read arrives parsed, and has the extensions rebuild what they tagged.

Stored data comes from outside the process, so `decode()` refuses an own `__proto__` key and a `constructor.prototype` shape, as `encode()` does: the objects it builds can never be given a prototype by the data. A tagged value no extension given can rebuild is refused too (`unknown-tag`), since newer code may have written it.

---

## Refusal reasons

`PlainDataError` carries `code` (`"plain-data-refused"`), `path`, `reason`, `description` (the sentence that ends the message), and `extensionReason` when an extension refused. Its `reason` is one of:

| `reason` | Refused because |
|---|---|
| `undefined` | JSON has no `undefined`. Leave the key out, or use `null` |
| `not-finite` | `NaN` and the infinities have no JSON form |
| `bigint` | JSON has no `bigint`. Carry it as a string |
| `date` | A `Date` would come back as text |
| `collection` | A `Map` or a `Set` would come back empty. Use an array or a plain object |
| `function`, `symbol` | Neither has a JSON form |
| `class-instance` | A class instance would come back as a plain object. Carry its plain value, and rebuild the object where the data is read |
| `cycle` | The value refers back to itself |
| `too-deep` | The value is nested deeper than a store's parser can read (512 levels) |
| `sparse-array` | An array's holes would come back as `null` |
| `array-property` | An array's own properties beside its elements would be dropped |
| `symbol-key` | A symbol key would be dropped |
| `accessor` | A getter or a setter, which is never run to read it. Carry the value itself |
| `lone-surrogate` | Half of a UTF-16 pair has no UTF-8 form, and a `jsonb` document refuses it |
| `nul` | A `jsonb` document cannot hold a NUL character, in a value or a key |
| `dangerous-key` | An own `__proto__` key or a `constructor.prototype` shape, the two prototype-pollution vectors |
| `reserved-key` | The key `$voltis`, which the codec tags values with |
| `extension` | An extension refused the object; `extensionReason` carries its own reason |
| `unknown-tag`, `malformed-tagged-value` | On the way back, a tagged value no extension given can rebuild |

`PlainDataError.describe(reason)` gives the sentence for a reason, for a module that rewords the error as one of its own. A message never holds the value itself, and a key that is not a plain name never reaches one.

---

## Extensions

A `PlainDataExtension` lets a module tell the codec about objects of its own: ones that travel as tagged text and are rebuilt, and ones that must never travel.

```typescript
// Illustrative — a value object of your own, carried as text
import { PlainDataCodec } from 'voltis/utilities';
import type { PlainDataClaim, PlainDataExtension, PlainDataRestoration } from 'voltis/utilities';

import { Money } from '@modules/Billing/Domain/ValueObjects/Money';

export class MoneyPlainDataExtension implements PlainDataExtension
{
    private static readonly TAG: string = 'billing.money';

    public claim(value: object): PlainDataClaim
    {
        if (value instanceof Money)
        {
            return { outcome: 'tagged', tag: MoneyPlainDataExtension.TAG, text: value.toString() };
        }

        return { outcome: 'unclaimed' };
    }

    public restore(tag: string, text: string): PlainDataRestoration
    {
        if (tag !== MoneyPlainDataExtension.TAG)
        {
            return { outcome: 'unknown-tag' };
        }

        return { outcome: 'restored', value: Money.parse(text) };
    }
}

const extensions = [new MoneyPlainDataExtension()];
const stored = PlainDataCodec.encode({ total: Money.parse('12.50 GBP') }, { extensions: extensions });
const restored = PlainDataCodec.decode(stored, { extensions: extensions });
```

- **`claim(value)`** is asked about every object the walk meets, before the codec's own rules, in the order the extensions were given. It answers `unclaimed` (the codec carries on), `tagged` with a tag and text (the object travels as text), or `refused` with a reason and a description (the object must not travel, which `PlainDataError` reports with `reason: 'extension'`).
- **`restore(tag, text)`** rebuilds a tagged value on the way back, or answers `unknown-tag` for a tag that is not its own. If it throws, the codec reports a `malformed-tagged-value`.
- **A tagged value is stored as `{ "$voltis": <tag>, "value": <text> }`,** which is why `$voltis` is a reserved key in your own data.
- **Name tags so they cannot collide** with another module's, such as with the module's name first.

An extension that refuses objects which must never be read at all goes first, since nothing reads an object before the extensions do.

---

## Where the framework uses it

The framework carries these through the codec, each with extensions of its own:

- **Job payloads,** checked when a job is queued ([Jobs](../queue/jobs.md));
- **Events a queued listener hears,** checked when the delivery is queued ([Events and listeners](../events/events-and-listeners.md#queued-listeners));
- **Session values,** checked when a value is stored ([Using the session](../session/using-the-session.md#what-a-value-may-hold)).

Those extensions are the framework's own:

- **Temporal values** from `voltis/datetime` (`Instant`, `LocalDate`, `LocalDateTime` and `LocalTime`) are carried as ISO text and rebuilt as themselves.
- **An object the ORM handed out,** such as a row or an entity loaded in a request, is refused at any depth: carry its id.

Neither is exported, so a direct call to `PlainDataCodec`, with no extension, refuses a temporal value as a class instance. Carry it as its ISO text, or give the codec an extension of your own.

---

## Related

- [PrototypeSafeJson](./prototype-safe-json.md) — the sibling boundary guard for JSON text from outside the process, whose two dangerous shapes `decode()` refuses too.
- [Jobs](../queue/jobs.md) — the payloads job classes are queued with.
- [Using the session](../session/using-the-session.md#what-a-value-may-hold) — the session values these rules govern.
- [Values and types](../database/values-and-types.md) — what a `jsonb` column holds and hands back.
- [Result](./result.md) — another `voltis/utilities` primitive: typed success and failure returns.
- [StringLeafWalker](./string-leaf-walker.md) — the sibling structure primitive: prototype-safe per-leaf transforms over nested values.
