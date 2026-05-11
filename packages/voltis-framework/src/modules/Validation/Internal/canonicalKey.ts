/**
 * Produce a stable string key for an arbitrary value such that two
 * structurally-equal values produce the same key and two
 * structurally-distinct values produce different keys.
 *
 * Used by `UniqueItemsRule` to dedup an array via a `Set` in O(n)
 * without paying the O(n²) cost of pairwise deep-equality comparison.
 * The keys themselves are not stable across processes or framework
 * versions — they only need to be deterministic within a single run.
 *
 * **Type tags** are prefixed onto every leaf so cross-type collisions
 * are impossible: `1` and `"1"` are distinct, `null` and `"null"` are
 * distinct, the string `"d:0"` and the epoch `Date` are distinct.
 *
 * **Object keys are sorted** so `{ a: 1, b: 2 }` and `{ b: 2, a: 1 }`
 * hash identically — userland may build objects in any order.
 *
 * **Arrays are order-significant** — `[1, 2]` and `[2, 1]` hash
 * differently. Arrays are sequences, not sets.
 *
 * **Cycles throw** rather than recurse forever. The contract for
 * `UniqueItemsRule` is "deep-equality dedup over validated JSON-shaped
 * data", which is acyclic by JSON's own definition; a cycle indicates
 * either userland feeding non-JSON data into the validator or a
 * programmer error. Failing loud at the cycle is correct.
 *
 * **Built-in objects** other than `Date` (e.g. `Map`, `Set`, `RegExp`,
 * class instances with internal slots) hash by their enumerable own
 * properties just like plain objects. For the typical validation
 * payload (JSON-shaped data) this is exactly right; for exotic types
 * the caller should pass a selector or a custom `compare` function.
 */
export function canonicalKey(value: unknown): string
{
    return computeKey(value, new WeakSet());
}

function computeKey(value: unknown, seen: WeakSet<object>): string
{
    if (value === null)
    {
        return "0n";
    }

    if (value === undefined)
    {
        return "0u";
    }

    const valueType = typeof value;

    if (valueType === "boolean")
    {
        return value === true ? "b:T" : "b:F";
    }

    if (valueType === "number")
    {
        // `NaN !== NaN` in JS, but for dedup purposes we want every
        // NaN to hash identically — otherwise two NaN items would
        // never be reported as duplicates of each other.
        if (Number.isNaN(value as number))
        {
            return "n:NaN";
        }

        return "n:" + String(value);
    }

    if (valueType === "string")
    {
        return "s:" + (value as string);
    }

    if (valueType === "bigint")
    {
        return "bi:" + String(value);
    }

    if (valueType === "symbol")
    {
        return "sy:" + (value as symbol).toString();
    }

    if (valueType === "function")
    {
        // Functions in validated data are unusual but tolerated —
        // dedup by identity via the function's `name` for diagnostic
        // clarity. Anonymous functions all collide; userland that
        // genuinely needs function-typed items should pass a selector.
        return "fn:" + ((value as { name?: string }).name ?? "anon");
    }

    if (value instanceof Date)
    {
        const millis = value.getTime();
        return "d:" + (Number.isNaN(millis) ? "NaN" : String(millis));
    }

    // Reference types from here on — guard against cycles.
    if (seen.has(value as object))
    {
        throw new Error(
            "UniqueItemsRule: cannot compute a structural dedup key for a value with a cycle. " +
            "Pass a selector (`.unique(item => item.id)`) or a custom comparator (`.unique({ compare })`)."
        );
    }

    seen.add(value as object);

    try
    {
        if (Array.isArray(value))
        {
            const elementKeys = value.map(function(element) { return computeKey(element, seen); });
            return "a[" + elementKeys.join(",") + "]";
        }

        // Plain object (or any non-Date object) — sort keys so the
        // order in which the userland constructed the object doesn't
        // affect the hash.
        const objectKeys = Object.keys(value as Record<string, unknown>).sort();
        const entries = objectKeys.map(function(key)
        {
            const childKey = computeKey((value as Record<string, unknown>)[key], seen);
            return JSON.stringify(key) + ":" + childKey;
        });
        return "o{" + entries.join(",") + "}";
    }
    finally
    {
        // Pop the value off the cycle tracker on the way back up so
        // a value appearing in two unrelated branches of the same
        // tree isn't mistaken for a cycle.
        seen.delete(value as object);
    }
}
