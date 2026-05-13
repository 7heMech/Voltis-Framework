import { walkPath } from "@voltis/modules/Validation/Helpers/resolveRefOrValue";

/**
 * Path-mutation primitives that back the `DataNormaliser` chain.
 *
 * These are internal to the Validation module — the public surface for
 * userland is `this.normalise(rawData)` on `RequestValidation`. The
 * helpers stay deliberately small and pure so each one is independently
 * testable; `DataNormaliser` composes them.
 *
 * ## Prototype-pollution guard
 *
 * Every write path is gated by both `Object.hasOwn` (for traversal) and
 * an explicit blocklist of segment names (`__proto__`, `constructor`,
 * `prototype`). Without the segment blocklist a payload crafted with
 * `{ '__proto__': { isAdmin: true } }` could mutate `Object.prototype`
 * via `setAtPath`, silently flipping unrelated payloads downstream.
 * The own-property guard on reads (mirrored from `walkPath`) prevents
 * the symmetric leak in `expandWildcardPath`.
 */

/**
 * Segment names that must never be traversed or written when mutating
 * an arbitrary payload by string path. Each one can be used to reach
 * `Object.prototype` (or a constructor's prototype) and alter shared
 * state observable from unrelated objects.
 */
const FORBIDDEN_SEGMENTS = new Set([
    "__proto__",
    "constructor",
    "prototype",
]);

/**
 * Plain-object check that excludes arrays, `null`, and class instances
 * with custom prototypes. We auto-create only plain objects when walking
 * a write path — never arrays, since the path-author's intent is
 * ambiguous (does `arr.0.x` mean "create an array" or "create an object
 * keyed by `'0'`?") and silently picking one is a footgun.
 */
function isPlainObject(value: unknown): value is Record<string, unknown>
{
    if (value === null || typeof value !== "object")
    {
        return false;
    }

    if (Array.isArray(value))
    {
        return false;
    }

    const prototype = Object.getPrototypeOf(value);
    return prototype === null || prototype === Object.prototype;
}

/**
 * A container the write helpers can step into: a plain object (we may
 * also auto-create these) or an array (we walk in by numeric segment
 * but never auto-create one). Class instances with custom prototypes
 * are excluded so the helpers cannot be coaxed into mutating user-
 * supplied class state — userland that needs that behaviour drops
 * into `.transform()` and writes the mutation explicitly.
 */
function isWritableContainer(value: unknown): value is Record<string, unknown> | unknown[]
{
    return isPlainObject(value) || Array.isArray(value);
}

/**
 * Write `value` at the leaf of a dot-notation `path` against `root`.
 *
 * Intermediate plain-object segments are auto-created when missing,
 * matching the `data.foo = data.foo ?? {}` idiom that prepare hooks
 * already write by hand. Array containers are never auto-created — if
 * `arr` is missing, `setAtPath(root, "arr.0.x", ...)` is a no-op.
 *
 * Returns `true` when the write occurred, `false` when the write was
 * rejected (forbidden segment, primitive cursor, or missing array
 * container). The caller can treat the boolean as a "did anything
 * change" signal, but the existing payload is never partially mutated
 * on a rejection — every prefix check runs before any mutation.
 */
export function setAtPath(root: unknown, path: string, value: unknown): boolean
{
    if (path === "" || !isWritableContainer(root))
    {
        return false;
    }

    const segments = path.split(".");

    for (const segment of segments)
    {
        if (FORBIDDEN_SEGMENTS.has(segment))
        {
            return false;
        }
    }

    let cursor: Record<string, unknown> | unknown[] = root;

    for (let index = 0; index < segments.length - 1; index++)
    {
        const segment = segments[index]!;

        if (Array.isArray(cursor))
        {
            // Walking into an array requires a numeric in-bounds
            // segment. We never auto-extend arrays — the path-author
            // could be reaching for an index that does not exist on
            // purpose (e.g. a wildcard expansion against an empty
            // array slot), and growing the array would be a noisy
            // side effect.
            if (!/^\d+$/.test(segment))
            {
                return false;
            }

            const arrayIndex = Number(segment);

            if (arrayIndex < 0 || arrayIndex >= cursor.length)
            {
                return false;
            }

            const next = cursor[arrayIndex];

            if (!isWritableContainer(next))
            {
                return false;
            }

            cursor = next;
            continue;
        }

        const next = cursor[segment];

        if (next === undefined && !Object.hasOwn(cursor, segment))
        {
            // Auto-create only when the *next* segment is a plain key.
            // If the next segment is numeric, the user almost certainly
            // wanted an array — we don't create one, so the whole write
            // is refused rather than silently fabricating a stringly-
            // keyed object that would then mis-behave downstream.
            const nextSegment = segments[index + 1];

            if (nextSegment !== undefined && /^\d+$/.test(nextSegment))
            {
                return false;
            }

            const created: Record<string, unknown> = {};
            cursor[segment] = created;
            cursor = created;
            continue;
        }

        if (!isWritableContainer(next))
        {
            return false;
        }

        cursor = next;
    }

    const leafSegment = segments[segments.length - 1]!;

    if (Array.isArray(cursor))
    {
        if (!/^\d+$/.test(leafSegment))
        {
            return false;
        }

        const arrayIndex = Number(leafSegment);

        if (arrayIndex < 0 || arrayIndex >= cursor.length)
        {
            return false;
        }

        cursor[arrayIndex] = value;
        return true;
    }

    cursor[leafSegment] = value;
    return true;
}

/**
 * Delete the leaf key of `path` against `root`. No-op if any segment
 * along the path is missing or non-traversable. Like `setAtPath`, the
 * write itself is gated by the forbidden-segment list so the helper
 * cannot be used to delete prototype keys.
 */
export function deleteAtPath(root: unknown, path: string): void
{
    if (path === "" || !isWritableContainer(root))
    {
        return;
    }

    const segments = path.split(".");

    for (const segment of segments)
    {
        if (FORBIDDEN_SEGMENTS.has(segment))
        {
            return;
        }
    }

    let cursor: Record<string, unknown> | unknown[] = root;

    for (let index = 0; index < segments.length - 1; index++)
    {
        const segment = segments[index]!;

        if (Array.isArray(cursor))
        {
            if (!/^\d+$/.test(segment))
            {
                return;
            }

            const arrayIndex = Number(segment);

            if (arrayIndex < 0 || arrayIndex >= cursor.length)
            {
                return;
            }

            const next = cursor[arrayIndex];

            if (!isWritableContainer(next))
            {
                return;
            }

            cursor = next;
            continue;
        }

        if (!Object.hasOwn(cursor, segment))
        {
            return;
        }

        const next = cursor[segment];

        if (!isWritableContainer(next))
        {
            return;
        }

        cursor = next;
    }

    const leafSegment = segments[segments.length - 1]!;

    if (Array.isArray(cursor))
    {
        if (!/^\d+$/.test(leafSegment))
        {
            return;
        }

        const arrayIndex = Number(leafSegment);

        if (arrayIndex < 0 || arrayIndex >= cursor.length)
        {
            return;
        }

        // Deleting an array index leaves a hole (the array's length is
        // unchanged and the slot becomes a sparse undefined). This is
        // intentional: it matches `delete arr[i]` semantics, and the
        // alternative (`splice`) would shift later indices and break
        // wildcard expansions that already resolved their concrete
        // paths for the caller's batch of operations.
        delete cursor[arrayIndex];
        return;
    }

    delete cursor[leafSegment];
}

/**
 * Expand a wildcard pattern against a concrete payload.
 *
 * The traversal walks only the prefix up to and **including** the last
 * `*` wildcard. The suffix after the last wildcard is appended verbatim
 * to each concrete expansion, regardless of whether the post-wildcard
 * key exists in the payload. This makes the helper usable for
 * write-side ops (`set`, `default`) that need to address a path that
 * does not exist yet — e.g. defaulting `attendees.*.email` against
 * `{ attendees: [{}, {}] }` yields `['attendees.0.email', 'attendees.1.email']`
 * so the caller can fill the missing emails.
 *
 * Read-side ops (`trim`, `lowercase`, ...) remain safe under this
 * relaxed semantic because every read goes through `readAtPath`, which
 * returns `undefined` for missing leaves and lets each op no-op on
 * type mismatch.
 *
 * Patterns without any wildcards are echoed back as the single
 * concrete path — existence is left to the downstream op. Patterns
 * whose prefix walk fails (wildcard target is not an array, missing
 * intermediate key, primitive cursor) return `[]`.
 *
 * Mirrors the single-segment semantics of `matchesWildcardPattern` in
 * `Helpers/wildcardMatcher.ts` (used by the messages layer) so that
 * `normalise()` paths and `messages()` keys behave the same way.
 */
export function expandWildcardPath(root: unknown, pattern: string): string[]
{
    if (pattern === "")
    {
        return [];
    }

    const segments = pattern.split(".");

    if (!segments.includes("*"))
    {
        return [pattern];
    }

    const lastWildcardIndex = segments.lastIndexOf("*");
    const prefixSegments = segments.slice(0, lastWildcardIndex + 1);
    const suffixSegments = segments.slice(lastWildcardIndex + 1);
    const suffix = suffixSegments.length === 0 ? "" : `.${suffixSegments.join(".")}`;

    const prefixPaths = expandPrefix(root, prefixSegments, 0, "");

    if (suffix === "")
    {
        return prefixPaths;
    }

    return prefixPaths.map(prefix => prefix + suffix);
}

function expandPrefix(
    cursor: unknown,
    segments: readonly string[],
    index: number,
    accumulatedPath: string,
): string[]
{
    if (index === segments.length)
    {
        return [accumulatedPath];
    }

    const segment = segments[index]!;

    if (segment === "*")
    {
        if (!Array.isArray(cursor))
        {
            return [];
        }

        const results: string[] = [];

        for (let arrayIndex = 0; arrayIndex < cursor.length; arrayIndex++)
        {
            const childPath = accumulatedPath === ""
                ? String(arrayIndex)
                : `${accumulatedPath}.${arrayIndex}`;

            results.push(
                ...expandPrefix(cursor[arrayIndex], segments, index + 1, childPath),
            );
        }

        return results;
    }

    if (cursor === null || cursor === undefined || typeof cursor !== "object")
    {
        return [];
    }

    if (Array.isArray(cursor))
    {
        if (!/^\d+$/.test(segment))
        {
            return [];
        }

        const arrayIndex = Number(segment);

        if (arrayIndex < 0 || arrayIndex >= cursor.length)
        {
            return [];
        }

        const childPath = accumulatedPath === "" ? segment : `${accumulatedPath}.${segment}`;
        return expandPrefix(cursor[arrayIndex], segments, index + 1, childPath);
    }

    if (!Object.hasOwn(cursor, segment))
    {
        return [];
    }

    const childPath = accumulatedPath === "" ? segment : `${accumulatedPath}.${segment}`;
    return expandPrefix(
        (cursor as Record<string, unknown>)[segment],
        segments,
        index + 1,
        childPath,
    );
}

/**
 * Read the current value at a concrete (non-wildcard) dot-path.
 *
 * Thin re-export so `DataNormaliser` does not have to import from
 * `Helpers/resolveRefOrValue` directly — keeps the normalisation
 * module's coupling visible in one place.
 */
export function readAtPath(root: unknown, path: string): unknown
{
    return walkPath(root, path);
}
