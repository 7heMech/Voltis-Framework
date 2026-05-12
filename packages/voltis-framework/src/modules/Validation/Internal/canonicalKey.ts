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
        // Functions in validated data are unusual but tolerated.
        // Dedup by **reference identity**, not by `Function.prototype.name`:
        // minifiers collapse every function name to a single letter, so
        // two unrelated functions would otherwise hash to the same key
        // under a production `--minify` build and trigger false-positive
        // `UniqueItemsRule` failures. The same access also folds every
        // anonymous function into a single bucket even before minification.
        //
        // The identity registry below assigns each distinct function
        // object a monotonically-increasing opaque ID on first sight,
        // keyed by the function reference itself (which the minifier
        // cannot mangle). Same reference → same key. Distinct functions
        // → distinct keys. No reliance on `.name` whatsoever.
        return functionIdentityKey(value as Function);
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
            // Length-prefix every child key and concatenate without a
            // separator. A naive `join(",")` was previously ambiguous:
            // a string element whose canonical form happened to contain
            // a comma (e.g. `"a,s:b"`) would collide with two adjacent
            // string elements (`"a"`, `"b"`), since both produce the
            // joined fragment `s:a,s:b`. The `<length>:<key>` framing
            // makes that impossible — the length tells the encoding
            // exactly how many bytes the child occupies, so adjacent
            // children can't bleed into each other regardless of what
            // characters they contain.
            const elementKeys = value.map(function(element) { return computeKey(element, seen); });
            return "a[" + elementKeys.map(lengthPrefix).join("") + "]";
        }

        // Plain object (or any non-Date object) — sort keys so the
        // order in which the userland constructed the object doesn't
        // affect the hash. Same length-prefix discipline as the array
        // branch: protects against a string value whose canonical form
        // contains the entry separator (or the `<key>:<value>` colon)
        // from colliding with the framing of an adjacent entry.
        const objectKeys = Object.keys(value as Record<string, unknown>).sort();
        const entries = objectKeys.map(function(key)
        {
            const encodedKey = JSON.stringify(key);
            const childKey = computeKey((value as Record<string, unknown>)[key], seen);
            return lengthPrefix(encodedKey) + lengthPrefix(childKey);
        });
        return "o{" + entries.join("") + "}";
    }
    finally
    {
        // Pop the value off the cycle tracker on the way back up so
        // a value appearing in two unrelated branches of the same
        // tree isn't mistaken for a cycle.
        seen.delete(value as object);
    }
}

/**
 * Frames an arbitrary string with a leading byte-length so that
 * concatenated frames can be parsed back into their original parts
 * unambiguously. Used by the array and object encoding branches to
 * avoid the classic delimiter-injection problem: a child key may
 * contain any character (commas from nested strings, brackets from
 * nested arrays, colons from anywhere), and a simple `join(",")`
 * would let those characters masquerade as framing punctuation.
 *
 * The `<length>:<part>` form is unambiguous because the digit run
 * terminates at the first `:` — any colons inside the part itself
 * are skipped by virtue of the length cap. Two distinct inputs can
 * never produce the same length-prefixed encoding.
 */
function lengthPrefix(part: string): string
{
    return part.length + ":" + part;
}

/**
 * Process-wide registry that assigns each function object a stable,
 * opaque numeric identity on first sight. The function reference is
 * the key — minifiers don't mangle object identity, only the `.name`
 * property — so two distinct functions always receive distinct IDs
 * and the same reference always recovers the same ID, regardless of
 * whether the build was minified.
 *
 * The map is a `WeakMap` so a function GC'd by userland frees its
 * registry slot automatically; the counter is monotonically
 * increasing and safely supports up to `Number.MAX_SAFE_INTEGER`
 * unique functions per process, which is far beyond any realistic
 * validation workload.
 */
const functionIdentities = new WeakMap<Function, number>();
let nextFunctionIdentity = 0;

function functionIdentityKey(callable: Function): string
{
    let identity = functionIdentities.get(callable);

    if (identity === undefined)
    {
        identity = nextFunctionIdentity++;
        functionIdentities.set(callable, identity);
    }

    return "fn:" + identity;
}
