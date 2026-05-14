/**
 * Stateless value-coercion routines used by the `DataNormaliser`
 * chain's `to*` methods.
 *
 * Every routine is **conservative**: when an input cannot be coerced
 * cleanly (NaN, empty string, `Invalid Date`, etc.) the original
 * value is returned untouched so the schema layer can produce a
 * useful error message that references the actual offending input
 * rather than `NaN` / `Invalid Date`. The chain methods on
 * `DataNormaliser` rely on this contract — without it, an `Email`
 * field that received the literal string `"not a number"` for `age`
 * would surface as "Expected a number" with no clue what the user
 * actually sent.
 *
 * The class exposes its routines as static methods because they hold
 * no state and the boolean string sets are private to the class. A
 * stateless utility is the right shape for type coercion: each call
 * is independent, the routines are pure, and grouping them under one
 * class name makes "the coercion rules" addressable as a single
 * concept rather than scattered free functions.
 */
export class ValueCoercer
{
    /**
     * Strings that `toBoolean` accepts as `true`. The set is closed —
     * any extension (e.g. localisation) belongs in a follow-up that
     * also considers the `false` set, not a one-off addition here.
     */
    private static readonly TRUE_STRINGS: ReadonlySet<string> = new Set([
        "true", "1", "yes", "on",
    ]);

    /**
     * Strings that `toBoolean` accepts as `false`. Includes the empty
     * string because form submissions frequently encode "checkbox not
     * ticked" as an empty value rather than omitting the field.
     */
    private static readonly FALSE_STRINGS: ReadonlySet<string> = new Set([
        "false", "0", "no", "off", "",
    ]);

    /**
     * String → `Number` via `Number(value)`. Returns the input
     * unchanged for non-strings, whitespace-only strings, strings
     * that produce `NaN`, and strings that produce `±Infinity` (e.g.
     * the literal string `"Infinity"`, or oversized scientific-notation
     * inputs like `"1e1000"` that overflow `Number`). All of those
     * are cases the schema should be allowed to reject with a
     * meaningful message rather than seeing a synthesised
     * `NaN` / `Infinity` in place of the user's actual input.
     */
    public static toNumber(value: unknown): unknown
    {
        if (typeof value !== "string")
        {
            return value;
        }

        if (value.trim() === "")
        {
            return value;
        }

        const parsed = Number(value);

        if (Number.isNaN(parsed) || !Number.isFinite(parsed))
        {
            return value;
        }

        return parsed;
    }

    /**
     * Integer coercion. Strings go through `Number(value)` and the
     * result is truncated with `Math.trunc`; existing numbers are
     * truncated directly. `NaN` and `±Infinity` pass through unchanged
     * so the schema can still reject them.
     *
     * Strings that do not fully parse (e.g. `"42abc"`, `"abc"`) are
     * left untouched. `parseInt` would partially parse those — taking
     * `"42abc"` as `42` and silently feeding it to the schema, which
     * would then accept it and the original malformed input would
     * never surface in the error message. `Number(...)` is strict: it
     * yields `NaN` for any string that is not entirely numeric (after
     * trimming and ignoring the leading sign / scientific notation /
     * hex literal forms that `Number` itself accepts), so the
     * defensive "leave bad input for the schema" contract holds. This
     * also keeps `toInteger` consistent with `toNumber`'s strictness.
     */
    public static toInteger(value: unknown): unknown
    {
        if (typeof value === "string")
        {
            if (value.trim() === "")
            {
                return value;
            }

            const asNumber = Number(value);

            // Reject both `NaN` and `±Infinity` symmetrically with the
            // number branch below. `Number("Infinity")` is a real,
            // finite-test-failing number — without the `isFinite` guard
            // the literal string `"Infinity"` would silently coerce to
            // the JS `Infinity` value, replicating exactly the class of
            // bug this routine was switched away from `parseInt` to
            // avoid (a string input downgrading the schema's error
            // message to a synthesised numeric).
            if (Number.isNaN(asNumber) || !Number.isFinite(asNumber))
            {
                return value;
            }

            return Math.trunc(asNumber);
        }

        if (typeof value === "number")
        {
            if (Number.isNaN(value) || !Number.isFinite(value))
            {
                return value;
            }

            return Math.trunc(value);
        }

        return value;
    }

    /**
     * Conservative string → boolean coercion using the closed
     * `TRUE_STRINGS` / `FALSE_STRINGS` sets above. Existing booleans
     * pass through. Anything outside the recognised sets (including
     * truthy-looking strings like `"TruE-ish"`) is left as-is, so
     * the schema's `v.boolean()` can reject it explicitly.
     */
    public static toBoolean(value: unknown): unknown
    {
        if (typeof value === "boolean")
        {
            return value;
        }

        if (typeof value !== "string")
        {
            return value;
        }

        const key = value.trim().toLowerCase();

        if (ValueCoercer.TRUE_STRINGS.has(key))
        {
            return true;
        }

        if (ValueCoercer.FALSE_STRINGS.has(key))
        {
            return false;
        }

        return value;
    }

    /**
     * String → `Date` via `new Date(value)`, but only when the
     * resulting `Date` is valid (`!isNaN(date.getTime())`). Invalid
     * date strings pass through so the schema's failure message can
     * reference the actual input rather than `Invalid Date`. Non-
     * strings (including existing `Date` instances and timestamps as
     * numbers) are returned unchanged — coercing a number-as-epoch
     * is intentional out-of-scope for MVP.
     *
     * TODO: introduce a `toInstant` sibling that produces a Voltis
     * `Instant` instead of a native `Date`. The existing `toDate`
     * stays for backwards compatibility with userland that already
     * chains it; the new helper will pair more cleanly with the
     * post-DateTime validator field set (`v.instant()`,
     * `v.zonedDateTime()`). The lint rule banning `new Date(...)`
     * outside the LuxonAdapter is relaxed for this file in
     * eslint.config.mjs while the migration is pending.
     */
    public static toDate(value: unknown): unknown
    {
        if (typeof value !== "string")
        {
            return value;
        }

        const date = new Date(value);

        if (Number.isNaN(date.getTime()))
        {
            return value;
        }

        return date;
    }

    /**
     * Coerce a raw `prepare()` payload to a plain object the
     * normaliser can chain over.
     *
     * `prepare()` receives the request body as `unknown`. Anything
     * that is not a **plain** object — `null`, `undefined`, primitives,
     * arrays, and class instances with a non-`Object.prototype` — is
     * wrapped to `{}` rather than passed through. The schema layer
     * downstream is what should produce the actual error when the
     * shape is wrong; the normaliser staying forgiving here lets
     * userland call `this.normalise(rawData)` without a pre-guard.
     *
     * The class-instance guard matters because `DataNormaliser`'s
     * constructor calls `structuredClone` on whatever this method
     * returns. `structuredClone` throws `DataCloneError` on values
     * with non-cloneable internal slots (functions on prototypes,
     * `WeakMap`, etc.), so letting a class instance slip through here
     * would crash the chain at construction time rather than fall
     * back gracefully. The check mirrors `PathMutator.isPlainObject`
     * — the two places that classify a value as "plain" must agree.
     * Objects created via `Object.create(null)` are accepted because
     * a null prototype is the canonical "no inherited surprises"
     * shape.
     */
    public static toPlainObject(rawData: unknown): Record<string, unknown>
    {
        if (rawData === null || rawData === undefined)
        {
            return {};
        }

        if (typeof rawData !== "object" || Array.isArray(rawData))
        {
            return {};
        }

        const prototype = Object.getPrototypeOf(rawData);

        if (prototype !== null && prototype !== Object.prototype)
        {
            return {};
        }

        return rawData as Record<string, unknown>;
    }
}
