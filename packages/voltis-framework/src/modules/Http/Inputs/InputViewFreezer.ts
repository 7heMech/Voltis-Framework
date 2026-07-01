/**
 * Deep-freezes a parsed input view so the per-request, memoised structure cannot be mutated after
 * it has been built and shared.
 *
 * `Object.freeze` alone is **shallow**: it freezes the top-level record but leaves the nested
 * objects and arrays the bracket-key expander produces fully writable. Because the view is memoised
 * and shared for the whole request, a handler or middleware doing `query.all().filter.status = 'x'`
 * (or `(await request.body.all()).user.role = 'admin'`) would silently corrupt the structure a later
 * `get('filter')` / `all()` reads. This walks the whole structure and freezes every container, so
 * the "frozen, read-only snapshot" contract holds at every depth, not just the first level.
 *
 * Safety contract, mirroring {@link StringLeafWalker} so the two agree on what counts as a structure:
 *
 * - **Only plain objects and arrays are frozen.** A value whose prototype is `null` (the expander's
 *   containers) or `Object.prototype` is a record to freeze; an array is frozen and recursed. Every
 *   other value is an **opaque leaf**: a multipart `File`, a `Date`, or any class instance is left
 *   untouched — it is a shared reference the view does not own (the same `File` is reachable through
 *   `request.formData()`), and freezing a host object is both pointless and surprising.
 * - **Leaves pass through.** Strings, numbers, `null`, and the opaque objects above are never frozen
 *   (a primitive cannot be, and an opaque object must not be).
 * - **Mutates in place and returns the same reference.** Like `Object.freeze`, the input is frozen
 *   and handed back — there is no clone. The view is built fresh per request, so there is nothing to
 *   alias; the structure is a finite tree (no cycles, since it is built from flat keys), so the walk
 *   always terminates.
 */
export class InputViewFreezer
{
    public static freeze<ViewType>(view: ViewType): Readonly<ViewType>
    {
        InputViewFreezer.freezeNode(view);

        return view;
    }

    private static freezeNode(node: unknown): void
    {
        if (Array.isArray(node))
        {
            for (const element of node)
            {
                InputViewFreezer.freezeNode(element);
            }

            Object.freeze(node);
            return;
        }

        if (InputViewFreezer.isPlainContainer(node))
        {
            for (const key of Object.keys(node))
            {
                InputViewFreezer.freezeNode(node[key]);
            }

            Object.freeze(node);
        }
    }

    private static isPlainContainer(value: unknown): value is Record<string, unknown>
    {
        if (typeof value !== "object" || value === null)
        {
            return false;
        }

        const prototype = Object.getPrototypeOf(value);

        return prototype === null || prototype === Object.prototype;
    }
}
