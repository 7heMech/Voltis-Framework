/**
 * A nested-object representation of validation errors.
 *
 * Leaves are arrays of error messages. Nested keys come from dot-notation
 * paths (e.g. `address.postcode` becomes `{ address: { postcode: [...] } }`).
 *
 * This is what `ErrorBag.nested()` returns and what frontend frameworks
 * actually need for inline form-field error rendering.
 *
 * ## The `_errors` reserved key
 *
 * When the SAME path is both a leaf (its own messages) AND a prefix
 * (has child paths under it), the leaf's messages are placed under a
 * reserved `_errors` key inside the inner object. Example:
 *
 * ```ts
 * bag.add('address',       'whole-shape error');
 * bag.add('address.line1', 'child error');
 *
 * bag.nested();
 * // {
 * //   address: {
 * //     _errors: ['whole-shape error'],
 * //     line1:   ['child error'],
 * //   }
 * // }
 * ```
 *
 * Without this convention the leaf and the nested children would
 * overwrite one another (whichever ordering of `add()` calls landed
 * second would silently win). Frontends that render nested forms can
 * read `_errors` to display the parent-level message alongside the
 * children.
 */
export type NestedErrors = {
    [key: string]: string[] | NestedErrors;
};

/**
 * Structured collection of validation errors keyed by dot-notation field path.
 *
 * Designed to expose three views:
 *  - `first()` — one message per field, ideal for compact form UX.
 *  - `all()` — every message per field, ideal for bulk error displays.
 *  - `nested()` — fully nested object shape, ideal for nested-form rendering.
 *
 * Internal storage is a flat `Map<dotPath, string[]>`; the nested view
 * is built on demand. Wildcard matching for indexed array paths
 * (e.g. `tags.*.name`) is handled at the message-lookup layer rather
 * than inside the bag itself, so the storage stays simple.
 */
export class ErrorBag
{
    /**
     * Reserved key used by `nested()` when a path is simultaneously a
     * leaf and a prefix — the leaf's messages live under this key
     * inside the prefix's inner object. See the `NestedErrors` JSDoc
     * for an example.
     */
    private static readonly RESERVED_LEAF_KEY: string = "_errors";

    private readonly errors: Map<string, string[]>;

    public constructor()
    {
        this.errors = new Map();
    }

    public add(field: string, message: string): void
    {
        const existing = this.errors.get(field);

        if (existing === undefined)
        {
            this.errors.set(field, [message]);
            return;
        }

        existing.push(message);
    }

    public has(field: string): boolean
    {
        return this.errors.has(field);
    }

    /**
     * Returns `true` if any error is registered exactly at `path` or
     * at any descendant path under it. With `path = "tags"` this
     * matches errors at `"tags"`, `"tags.0"`, `"tags.0.name"`, and so
     * on — useful when a validator that owns a subtree (e.g.
     * `ArrayField`) needs to know whether errors already exist
     * anywhere in its scope before contributing more.
     *
     * Iterates the underlying `Map`'s keys directly (no `all()`-style
     * materialisation) and short-circuits on the first match, so this
     * is allocation-free and O(N) worst case in the number of
     * distinct error fields. The exact-path check runs first so the
     * common "no errors yet" case settles in O(1) without scanning.
     */
    public hasErrorAtOrUnder(path: string): boolean
    {
        if (this.errors.has(path))
        {
            return true;
        }

        const childPrefix = `${path}.`;

        for (const key of this.errors.keys())
        {
            if (key.startsWith(childPrefix))
            {
                return true;
            }
        }

        return false;
    }

    public isEmpty(): boolean
    {
        return this.errors.size === 0;
    }

    public count(): number
    {
        let total = 0;

        for (const messages of this.errors.values())
        {
            total += messages.length;
        }

        return total;
    }

    /**
     * Returns the first error message per field, as a flat object.
     *
     * The output is constructed via `Object.create(null)` for the
     * same reason as `nested()` — a field literally named
     * `"__proto__"` (or `"constructor"`) would otherwise trigger the
     * Object.prototype setter on bracket assignment and silently
     * drop the message rather than landing as a plain key. JSON
     * serialisation and `Object.entries(...)` iteration of the
     * returned dictionary are unaffected.
     */
    public first(): Record<string, string>
    {
        const output = Object.create(null) as Record<string, string>;

        for (const [field, messages] of this.errors.entries())
        {
            if (messages.length > 0)
            {
                output[field] = messages[0]!;
            }
        }

        return output;
    }

    /**
     * Returns all error messages per field, keyed by dot-notation path.
     * This shape matches `ValidationException.errors`, so it's what we hand
     * to the HTTP exception.
     *
     * Built on a null-prototype dictionary for the same reason as
     * `first()` and `nested()` — a path segment of `"__proto__"`
     * must not silently mutate the prototype of the returned record
     * when it round-trips through the 422 response payload.
     */
    public all(): Record<string, string[]>
    {
        const output = Object.create(null) as Record<string, string[]>;

        for (const [field, messages] of this.errors.entries())
        {
            output[field] = [...messages];
        }

        return output;
    }

    /**
     * Returns a fully nested object shape derived from dot-notation
     * field paths. `address.postcode` becomes
     * `{ address: { postcode: [...] } }`.
     *
     * When a path is simultaneously a leaf and a prefix (e.g. errors
     * exist for both `address` and `address.line1`), the leaf's
     * messages are placed under the reserved `_errors` key inside
     * the prefix's inner object. See the `NestedErrors` JSDoc for
     * the convention.
     */
    public nested(): NestedErrors
    {
        const output = Object.create(null) as NestedErrors;

        for (const [field, messages] of this.errors.entries())
        {
            this.placeNested(output, field.split("."), [...messages]);
        }

        return output;
    }

    public merge(other: ErrorBag): void
    {
        for (const [field, messages] of other.errors.entries())
        {
            for (const message of messages)
            {
                this.add(field, message);
            }
        }
    }

    /**
     * Insert one entry into the nested view. Walks `segments` to find
     * the right insertion point, then deposits `messages` at the leaf.
     *
     * Two collision cases are handled losslessly:
     *
     *  1. **Leaf-then-prefix**: a previous leaf at this prefix
     *     position is promoted to `RESERVED_LEAF_KEY` inside a new
     *     inner object so we can descend into it for the child path.
     *  2. **Prefix-then-leaf**: a previous nested object at this leaf
     *     position has the new messages folded into its
     *     `RESERVED_LEAF_KEY`, preserving the existing children.
     *
     * Both directions converge on the same final shape regardless of
     * which order the original `add()` calls happened.
     *
     * Every intermediate accumulator is constructed via
     * `Object.create(null)` so the structure is a pure dictionary
     * with no inherited keys. Two concrete problems this avoids:
     *
     *  - **`__proto__` / `constructor`** as a path segment would
     *    otherwise hit the corresponding Object.prototype setter
     *    when bracket-assigned. With a null prototype the segment is
     *    a plain key, indistinguishable from `'foo'`.
     *  - **Inherited methods** (`toString`, `hasOwnProperty`, ...)
     *    on a regular `{}` cursor surface as defined values when
     *    bracket-read. The descent loop's `next === undefined` check
     *    would then fall through to the "existing object" branch and
     *    point `cursor` at e.g. `Object.prototype.toString` — a
     *    silent corruption that ends with error messages assigned to
     *    a global function. Null-prototype cursors make `cursor[seg]`
     *    return `undefined` for any non-own key, restoring the
     *    intended branch.
     *
     * Field segments come from schema-defined paths today (not raw
     * user input), so this is hardening rather than an active exploit
     * fix — but `Object.create(null)` costs nothing and removes the
     * entire bug class.
     */
    private placeNested(target: NestedErrors, segments: string[], messages: string[]): void
    {
        const lastIndex = segments.length - 1;
        let cursor: NestedErrors = target;

        for (let index = 0; index < lastIndex; index++)
        {
            const segment = segments[index]!;
            const next = cursor[segment];

            if (next === undefined)
            {
                const replacement = Object.create(null) as NestedErrors;
                cursor[segment] = replacement;
                cursor = replacement;
            }
            else if (Array.isArray(next))
            {
                // Existing leaf at a prefix position — promote it to
                // RESERVED_LEAF_KEY so we don't lose those messages
                // when descending for the child path.
                const replacement = Object.create(null) as NestedErrors;
                replacement[ErrorBag.RESERVED_LEAF_KEY] = next;
                cursor[segment] = replacement;
                cursor = replacement;
            }
            else
            {
                cursor = next;
            }
        }

        const leafSegment = segments[lastIndex]!;
        const existing = cursor[leafSegment];

        if (existing === undefined)
        {
            cursor[leafSegment] = messages;
            return;
        }

        if (Array.isArray(existing))
        {
            // Same path inserted twice via separate placeNested calls
            // (rare in practice — the Map dedupes by key — but
            // defensive). Concat so neither set of messages is lost.
            cursor[leafSegment] = [...existing, ...messages];
            return;
        }

        // Existing nested object at this leaf position — fold the new
        // messages into its RESERVED_LEAF_KEY rather than overwriting
        // the children.
        const inner = existing as NestedErrors;
        const innerLeaf = inner[ErrorBag.RESERVED_LEAF_KEY];

        if (Array.isArray(innerLeaf))
        {
            inner[ErrorBag.RESERVED_LEAF_KEY] = [...innerLeaf, ...messages];
        }
        else
        {
            inner[ErrorBag.RESERVED_LEAF_KEY] = messages;
        }
    }
}
