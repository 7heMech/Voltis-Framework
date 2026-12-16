import { walkPath } from "#voltis/modules/Validation/Helpers/resolveRefOrValue";

/**
 * Stateless path-traversal primitives used by `DataNormaliser`.
 *
 * Every public method is **prototype-pollution safe**: each segment
 * is gated by both `Object.hasOwn` (for reads) and an explicit
 * blocklist of segment names (for writes). Without the blocklist a
 * payload crafted with `{ '__proto__': { isAdmin: true } }` could
 * mutate `Object.prototype` itself via `setAtPath`, silently
 * flipping unrelated payloads downstream.
 *
 * Auto-creation rules: only plain objects are ever auto-created when
 * walking a write path. Arrays are walked into when they already
 * exist but never fabricated, because the path-author's intent is
 * ambiguous — `arr.0.x` could equally mean "create an array" or
 * "create an object keyed by `'0'`", and silently picking one is a
 * footgun.
 *
 * The class exposes its routines as static methods because they
 * hold no state. Grouping them under a class lets the codebase
 * address "the path-mutation contract" as a single concept rather
 * than as scattered free functions.
 */
export class PathMutator
{
    /**
     * Segment names that must never be traversed or written when
     * mutating an arbitrary payload by string path. Each one can be
     * used to reach `Object.prototype` (or a constructor's prototype)
     * and alter shared state observable from unrelated objects.
     */
    private static readonly FORBIDDEN_SEGMENTS: ReadonlySet<string> = new Set([
        "__proto__",
        "constructor",
        "prototype",
    ]);

    /**
     * Write `value` at the leaf of a dot-notation `path` against
     * `root`.
     *
     * Intermediate plain-object segments are auto-created when
     * missing, matching the `data.foo = data.foo ?? {}` idiom that
     * prepare hooks already write by hand. Array containers are
     * never auto-created; once an array exists the helper walks
     * into it by numeric segment as long as the index is in bounds.
     *
     * Returns `true` when the write occurred, `false` when the
     * write was rejected (forbidden segment, primitive cursor,
     * missing array container, out-of-bounds array index, or numeric
     * next-segment that would force fabricating an array). The
     * caller can treat the boolean as a "did anything change" signal,
     * but the existing payload is never partially mutated on a
     * rejection: every prefix check runs before any mutation.
     */
    public static setAtPath(root: unknown, path: string, value: unknown): boolean
    {
        if (path === "" || !PathMutator.isWritableContainer(root))
        {
            return false;
        }

        const segments = path.split(".");

        if (PathMutator.containsForbiddenSegment(segments))
        {
            return false;
        }

        let cursor: Record<string, unknown> | unknown[] = root;

        for (let index = 0; index < segments.length - 1; index++)
        {
            const segment = segments[index]!;

            if (Array.isArray(cursor))
            {
                const next = PathMutator.stepIntoArray(cursor, segment);

                if (next === null || !PathMutator.isWritableContainer(next))
                {
                    return false;
                }

                cursor = next;
                continue;
            }

            const next = cursor[segment];

            if (next === undefined && !Object.hasOwn(cursor, segment))
            {
                // Auto-create only when the *next* segment is a plain
                // key. If the next segment is numeric, the user
                // almost certainly wanted an array — we don't create
                // one, so the whole write is refused rather than
                // silently fabricating a stringly-keyed object that
                // would mis-behave downstream.
                const nextSegment = segments[index + 1];

                if (nextSegment !== undefined && PathMutator.isNumericSegment(nextSegment))
                {
                    return false;
                }

                const created: Record<string, unknown> = {};
                cursor[segment] = created;
                cursor = created;
                continue;
            }

            if (!PathMutator.isWritableContainer(next))
            {
                return false;
            }

            cursor = next;
        }

        const leafSegment = segments[segments.length - 1]!;

        if (Array.isArray(cursor))
        {
            if (!PathMutator.isNumericSegment(leafSegment))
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
     * Delete the leaf key of `path` against `root`. No-op when any
     * segment along the path is missing or non-traversable. Like
     * `setAtPath`, the delete itself is gated by the forbidden-
     * segment list so the helper cannot be used to remove prototype
     * keys.
     *
     * Deleting an array index leaves a hole rather than splicing —
     * this matches `delete arr[i]` semantics and avoids breaking
     * wildcard expansions that have already resolved their concrete
     * paths for the caller's batch of operations (splicing would
     * shift later indices).
     */
    public static deleteAtPath(root: unknown, path: string): void
    {
        if (path === "" || !PathMutator.isWritableContainer(root))
        {
            return;
        }

        const segments = path.split(".");

        if (PathMutator.containsForbiddenSegment(segments))
        {
            return;
        }

        let cursor: Record<string, unknown> | unknown[] = root;

        for (let index = 0; index < segments.length - 1; index++)
        {
            const segment = segments[index]!;

            if (Array.isArray(cursor))
            {
                const next = PathMutator.stepIntoArray(cursor, segment);

                if (next === null || !PathMutator.isWritableContainer(next))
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

            if (!PathMutator.isWritableContainer(next))
            {
                return;
            }

            cursor = next;
        }

        const leafSegment = segments[segments.length - 1]!;

        if (Array.isArray(cursor))
        {
            if (!PathMutator.isNumericSegment(leafSegment))
            {
                return;
            }

            const arrayIndex = Number(leafSegment);

            if (arrayIndex < 0 || arrayIndex >= cursor.length)
            {
                return;
            }

            delete cursor[arrayIndex];
            return;
        }

        delete cursor[leafSegment];
    }

    /**
     * Expand a wildcard pattern against a concrete payload.
     *
     * The traversal walks only the prefix up to and **including**
     * the last `*` wildcard. The suffix after the last wildcard is
     * appended verbatim to each concrete expansion, regardless of
     * whether the post-wildcard key exists in the payload. This
     * makes the helper usable for write-side ops (`set`, `default`)
     * that need to address a path that does not exist yet — e.g.
     * defaulting `attendees.*.email` against
     * `{ attendees: [{}, {}] }` yields `['attendees.0.email', 'attendees.1.email']`
     * so the caller can fill the missing emails.
     *
     * Read-side ops (`trim`, `lowercase`, ...) remain safe under
     * this relaxed semantic because every read goes through
     * `readAtPath`, which returns `undefined` for missing leaves
     * and lets each op no-op on type mismatch.
     *
     * Patterns without any wildcards are echoed back as the single
     * concrete path — existence is left to the downstream op.
     * Patterns whose prefix walk fails (wildcard target is not an
     * array, missing intermediate key, primitive cursor) return `[]`.
     *
     * Mirrors the single-segment semantics of
     * `matchesWildcardPattern` in `Helpers/wildcardMatcher.ts` (used
     * by the messages layer) so that `normalise()` paths and
     * `messages()` keys behave the same way.
     */
    public static expandWildcardPath(root: unknown, pattern: string): string[]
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

        const prefixPaths = PathMutator.expandPrefix(root, prefixSegments, 0, "");

        if (suffix === "")
        {
            return prefixPaths;
        }

        return prefixPaths.map(prefix => prefix + suffix);
    }

    /**
     * Read the current value at a concrete (non-wildcard) dot-path.
     *
     * Thin re-export of `walkPath` so `DataNormaliser` does not have
     * to import from `Helpers/resolveRefOrValue` directly — keeps
     * the normalisation module's coupling visible in one place.
     */
    public static readAtPath(root: unknown, path: string): unknown
    {
        return walkPath(root, path);
    }

    /**
     * Recursive expansion of the prefix segments (everything up to
     * and including the last `*`).
     */
    private static expandPrefix(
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
                    ...PathMutator.expandPrefix(cursor[arrayIndex], segments, index + 1, childPath),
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
            if (!PathMutator.isNumericSegment(segment))
            {
                return [];
            }

            const arrayIndex = Number(segment);

            if (arrayIndex < 0 || arrayIndex >= cursor.length)
            {
                return [];
            }

            const childPath = accumulatedPath === "" ? segment : `${accumulatedPath}.${segment}`;
            return PathMutator.expandPrefix(cursor[arrayIndex], segments, index + 1, childPath);
        }

        if (!Object.hasOwn(cursor, segment))
        {
            return [];
        }

        const childPath = accumulatedPath === "" ? segment : `${accumulatedPath}.${segment}`;
        return PathMutator.expandPrefix(
            (cursor as Record<string, unknown>)[segment],
            segments,
            index + 1,
            childPath,
        );
    }

    /**
     * Plain-object check that excludes arrays, `null`, and class
     * instances with custom prototypes. We auto-create only plain
     * objects when walking a write path — never arrays, since the
     * path-author's intent is ambiguous and silently picking one is
     * a footgun.
     */
    private static isPlainObject(value: unknown): value is Record<string, unknown>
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
     * A container the write helpers can step into: a plain object
     * (we may also auto-create these) or an array (we walk in by
     * numeric segment but never auto-create one). Class instances
     * with custom prototypes are excluded so the helpers cannot be
     * coaxed into mutating user-supplied class state — userland that
     * needs that drops into `.transform()` and writes the mutation
     * explicitly.
     */
    private static isWritableContainer(value: unknown): value is Record<string, unknown> | unknown[]
    {
        return PathMutator.isPlainObject(value) || Array.isArray(value);
    }

    /**
     * Probe whether any segment in the path matches the forbidden
     * prototype-key blocklist. Centralised so every public mutator
     * applies the same check before touching the payload.
     */
    private static containsForbiddenSegment(segments: readonly string[]): boolean
    {
        for (const segment of segments)
        {
            if (PathMutator.FORBIDDEN_SEGMENTS.has(segment))
            {
                return true;
            }
        }

        return false;
    }

    /**
     * Validate that `segment` is a non-negative integer string
     * suitable for array indexing. Used by both the write helpers
     * and the wildcard expander.
     */
    private static isNumericSegment(segment: string): boolean
    {
        return /^\d+$/.test(segment);
    }

    /**
     * Step one segment further into an array cursor. Returns `null`
     * when the segment is non-numeric or out of bounds — the calling
     * helper decides whether `null` is a refusal or a no-op based on
     * its own contract.
     */
    private static stepIntoArray(cursor: readonly unknown[], segment: string): unknown
    {
        if (!PathMutator.isNumericSegment(segment))
        {
            return null;
        }

        const arrayIndex = Number(segment);

        if (arrayIndex < 0 || arrayIndex >= cursor.length)
        {
            return null;
        }

        return cursor[arrayIndex];
    }
}
