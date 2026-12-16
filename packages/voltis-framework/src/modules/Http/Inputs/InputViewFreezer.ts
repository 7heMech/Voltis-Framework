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
 *   containers) or `Object.prototype` is a record to freeze; an array is frozen and walked. Every
 *   other value is an **opaque leaf**: a multipart `File`, a `Date`, or any class instance is left
 *   untouched — it is a shared reference the view does not own (the same `File` is reachable through
 *   `request.formData()`), and freezing a host object is both pointless and surprising.
 * - **Leaves pass through.** Strings, numbers, `null`, and the opaque objects above are never frozen
 *   (a primitive cannot be, and an opaque object must not be).
 * - **Mutates in place and returns the same reference.** Like `Object.freeze`, the input is frozen
 *   and handed back — there is no clone.
 * - **Any depth.** The walk keeps its own list of the containers still to freeze rather than calling
 *   itself, so a deep structure cannot overflow the call stack. Each container is walked once, which
 *   also ends the walk on a structure that holds itself.
 */
export class InputViewFreezer
{
    public static freeze<ViewType>(view: ViewType): Readonly<ViewType>
    {
        if (InputViewFreezer.isPlainContainer(view) === false)
        {
            return view;
        }

        // A container is walked once, by identity rather than by whether it is
        // frozen already: a container frozen by other code may still hold
        // writable children.
        const walkedContainers = new WeakSet<object>([view]);
        const containersToFreeze: Array<unknown[] | Record<string, unknown>> = [view];

        while (containersToFreeze.length > 0)
        {
            const container = containersToFreeze.pop() as unknown[] | Record<string, unknown>;
            const children = Array.isArray(container) ? container : Object.values(container);

            // The children are read before the container is frozen: the runtime
            // reads a frozen array's elements several times more slowly.
            for (const child of children)
            {
                if (InputViewFreezer.isPlainContainer(child) && walkedContainers.has(child) === false)
                {
                    walkedContainers.add(child);
                    containersToFreeze.push(child);
                }
            }

            Object.freeze(container);
        }

        return view;
    }

    private static isPlainContainer(value: unknown): value is unknown[] | Record<string, unknown>
    {
        if (typeof value !== "object" || value === null)
        {
            return false;
        }

        if (Array.isArray(value))
        {
            return true;
        }

        const prototype = Object.getPrototypeOf(value);

        return prototype === null || prototype === Object.prototype;
    }
}
