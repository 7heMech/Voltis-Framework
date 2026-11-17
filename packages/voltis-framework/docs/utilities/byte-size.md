# ByteSize

`ByteSize` turns IEC binary units into plain byte counts, so any size setting reads as intent rather than arithmetic:

```typescript
import { ByteSize } from 'voltis/utilities';

ByteSize.mebibytes(16);   // 16777216 — instead of 16 * 1024 * 1024
ByteSize.kibibytes(64);   // 65536
```

It exists because byte counts written as raw arithmetic are easy to mistype and slow to review — `16777216` and `16 * 1024 * 1024` both bury the intent that matters ("16 MiB"). Anywhere the framework (or your own code) takes a size in bytes, a `ByteSize` call documents itself.

## The factories

| Method | Multiplier | Example |
| --- | --- | --- |
| `ByteSize.bytes(n)` | 1 | `ByteSize.bytes(512)` → `512` |
| `ByteSize.kibibytes(n)` | 1024 | `ByteSize.kibibytes(64)` → `65536` |
| `ByteSize.mebibytes(n)` | 1024² | `ByteSize.mebibytes(16)` → `16777216` |
| `ByteSize.gibibytes(n)` | 1024³ | `ByteSize.gibibytes(1)` → `1073741824` |

Behaviour and constraints:

- **Every factory returns a plain `number`.** There is no wrapper type to unwrap, and raw byte counts remain accepted everywhere a `ByteSize` value is — `maxBodySize: 16777216` and `maxBodySize: ByteSize.mebibytes(16)` are identical. The class is pure convenience.
- **Units are IEC binary** (1 KiB = 1024 bytes), matching how memory and buffer sizes are actually measured — not decimal SI units (1 kB = 1000 bytes).
- **Fractional unit values are supported** — `ByteSize.mebibytes(1.5)` is `1572864`. Results are floored to a whole number of bytes.
- **Invalid input throws a `RangeError`**: `NaN`, `Infinity`, negative values (`-0` included — a negative-signed zero is always a caller bug), and results beyond `Number.MAX_SAFE_INTEGER` are all rejected with a message naming the offending method.

## `isPositiveByteCount()`

The companion predicate answers "is this value usable as a byte-count limit?" — a positive whole number within safe-integer range:

```typescript
ByteSize.isPositiveByteCount(16777216);   // true
ByteSize.isPositiveByteCount(0);          // false — a zero cap is never deliberate
ByteSize.isPositiveByteCount(1.5);        // false — fractional bytes are not transmissible
ByteSize.isPositiveByteCount('16777216'); // false — strings are not coerced
```

This is the same predicate the framework uses to validate `http.maxBodySize` at boot and `.maxBodySize(...)` arguments at route registration, so userland code that pre-validates a size setting agrees with the framework's own acceptance rules by construction.

## Where it is used

- **[Request size limits](../core-concepts/http/request-size-limits.md)** — `http.maxBodySize` in `config/http.ts` and per-route `.maxBodySize(...)` overrides are the canonical consumers.
- **Any byte-count setting of your own** — log-rotation thresholds, cache budgets, upload quotas. A `ByteSize` value is just a `number`, so it slots into any numeric config key.

---

## Related

- [Request size limits](../core-concepts/http/request-size-limits.md) — the request-body cap whose config and route overrides `ByteSize` was built for.
- [Result](./result.md) — another `voltis/utilities` primitive: typed success/failure returns for functions where failure is part of the API surface.
- [StringLeafWalker](./string-leaf-walker.md) — the sibling `voltis/utilities` primitive: applies a per-leaf function to every string in a nested structure.
- [BracketKeyExpander](./bracket-key-expander.md) — the sibling `voltis/utilities` primitive: expands flat bracket-notation keys into nested objects / arrays.
- [PromiseSettlement](./promise-settlement.md) — the sibling `voltis/utilities` primitive: bounded waiting on a promise with leak-free timers.
- [Configuration](../config/index.md) — `config/*.ts` files and the `env()` helper that `ByteSize` values typically sit alongside.
- [PrototypeSafeJson](./prototype-safe-json.md) — the sibling boundary guard: prototype-safe JSON parsing and sanitising (own `__proto__` / `constructor.prototype` keys rejected or stripped).
- [PlainDataCodec](./plain-data-codec.md) — the sibling boundary primitive: what counts as plain data on its way into a JSON store and back, the rules job payloads, queued events and session values share.
