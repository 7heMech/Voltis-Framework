import {
    MaxFieldCountExceededError,
    MaxNestingDepthExceededError,
} from "#voltis/modules/Utilities/BracketKeyExpander/Errors/KeyExpansionError";

/**
 * Tuning for {@link BracketKeyExpander}. Both are denial-of-service guards; sane defaults apply
 * when a value is omitted.
 */
export type BracketKeyExpanderOptions = {
    /** Maximum path segments in one key (`a[b][c]` = 3). Beyond it throws. Default 16. */
    readonly maxDepth: number;
    /** Maximum number of input entries processed. Beyond it throws. Default 1000. */
    readonly maxFields: number;
};

/**
 * Per-call build state. Held in locals (never on the instance) so `expand()` is re-entrant-safe
 * and the expander stays stateless after construction.
 *
 * - `root` is the null-prototype object every key is inserted into.
 * - `arrayNodes` marks which containers were built from array markers (`[]` / `[n]`) and should
 *   materialise into a dense array; a container leaves the set the moment a named key forces it to
 *   stay an object.
 * - `appendCursors` tracks the next index an `[]` append should use for each array container,
 *   kept ahead of the highest explicit `[n]` index so a later `[]` lands after it.
 */
type ExpansionState = {
    readonly root: Record<string, unknown>;
    readonly arrayNodes: WeakSet<object>;
    readonly appendCursors: WeakMap<object, number>;
};

/**
 * Expands flat, bracket-notation keyed entries into a nested object / array structure —
 * `user[name]` → `{ user: { name } }`, `tags[]` → an array, `items[0][sku]` →
 * `{ items: [ { sku } ] }`.
 *
 * Encoding-agnostic by design: it consumes any `Iterable<[string, unknown]>` and knows nothing
 * about HTTP, `FormData`, or query strings, so the same engine serves form bodies today and query
 * strings too. Leaf values are opaque (`unknown`) and pass through untouched — a multipart `File`
 * lands as a leaf exactly like a string.
 *
 * Security contract (benchmarked against `qs`):
 *
 * - **Expansion never reaches a prototype.** Every container is a null-prototype object, and the
 *   dangerous keys (`__proto__`, `constructor`, `prototype`) are written with
 *   `Object.defineProperty`, so such a field is kept as own data rather than reaching any
 *   prototype — neutralised, not rejected. The key itself stays in the result, so copying the
 *   result into an ordinary object with `Object.assign()` or a deep merge would replace that
 *   object's prototype: the HTTP layer refuses such a key, through `PrototypeSafeJson`, before a
 *   request's form body or query string reaches a handler (`Http/Inputs/InputPrototypeKeyGuard`).
 * - **Two fail-loud denial-of-service limits.** `maxDepth` (per-key nesting) throws
 *   {@link MaxNestingDepthExceededError}; `maxFields` (number of input entries) throws
 *   {@link MaxFieldCountExceededError}. No array-index limit is needed because arrays are built
 *   through an index→value map and materialised densely — a huge index like `a[999999]` never
 *   allocates a backing array.
 * - **Arrays are dense and index-ordered; bare repeated scalar keys are last-wins.** Arrays are
 *   opt-in via explicit `[]` / `[n]` only, never implicit from duplicate plain keys — which avoids
 *   the array-type-confusion class of HTTP Parameter Pollution.
 *
 * Ambiguous (but non-malicious) input resolves leniently and never throws: a malformed key
 * (unbalanced / trailing brackets) is stored verbatim as a single top-level key; a type conflict
 * (scalar where a container is needed, or array vs object at one node) resolves last-write-wins /
 * coerce-to-object.
 */
export class BracketKeyExpander
{
    private static readonly DEFAULT_MAX_DEPTH: number = 16;
    private static readonly DEFAULT_MAX_FIELDS: number = 1000;

    private static readonly FORBIDDEN_SEGMENTS: ReadonlySet<string> = new Set([
        "__proto__",
        "constructor",
        "prototype",
    ]);

    private readonly maxDepth: number;
    private readonly maxFields: number;

    public constructor(options?: Partial<BracketKeyExpanderOptions>)
    {
        this.maxDepth = options?.maxDepth ?? BracketKeyExpander.DEFAULT_MAX_DEPTH;
        this.maxFields = options?.maxFields ?? BracketKeyExpander.DEFAULT_MAX_FIELDS;
    }

    public expand(entries: Iterable<readonly [string, unknown]>): Record<string, unknown>
    {
        const state: ExpansionState = {
            root: BracketKeyExpander.createContainer(),
            arrayNodes: new WeakSet<object>(),
            appendCursors: new WeakMap<object, number>(),
        };

        let fieldCount = 0;

        for (const [key, value] of entries)
        {
            fieldCount += 1;

            if (fieldCount > this.maxFields)
            {
                throw new MaxFieldCountExceededError(this.maxFields);
            }

            this.insert(state, key, value);
        }

        return BracketKeyExpander.materialise(state, state.root) as Record<string, unknown>;
    }

    private insert(state: ExpansionState, key: string, value: unknown): void
    {
        const segments = BracketKeyExpander.parseKey(key);

        // A malformed key (unbalanced or trailing brackets) is never reinterpreted: it is stored
        // verbatim as a single top-level key so the value is preserved, not silently mis-parsed.
        if (segments === null)
        {
            BracketKeyExpander.assignKey(state.root, key, value);
            return;
        }

        if (segments.length > this.maxDepth)
        {
            throw new MaxNestingDepthExceededError(key, segments.length, this.maxDepth);
        }

        let current = state.root;

        for (let index = 0; index < segments.length; index += 1)
        {
            const segment = segments[index];
            const isRoot = index === 0;
            const isLast = index === segments.length - 1;

            const containerKey = BracketKeyExpander.resolveKey(state, current, segment, isRoot);

            if (isLast)
            {
                BracketKeyExpander.assignKey(current, containerKey, value);
                return;
            }

            const childShouldBeArray = BracketKeyExpander.isArrayMarker(segments[index + 1]);
            current = BracketKeyExpander.descend(state, current, containerKey, childShouldBeArray);
        }
    }

    /**
     * Resolve the concrete container key for a segment, applying array semantics and the
     * array→object coercion a named segment forces. The root segment is always an object key.
     */
    private static resolveKey(
        state: ExpansionState,
        container: Record<string, unknown>,
        segment: string,
        isRoot: boolean
    ): string
    {
        if (isRoot)
        {
            return segment;
        }

        if (segment === "")
        {
            if (state.arrayNodes.has(container))
            {
                const next = state.appendCursors.get(container) ?? 0;
                state.appendCursors.set(container, next + 1);
                return String(next);
            }

            return "";
        }

        if (BracketKeyExpander.isArrayIndex(segment))
        {
            if (state.arrayNodes.has(container))
            {
                const index = Number(segment);
                const cursor = state.appendCursors.get(container) ?? 0;

                if (index + 1 > cursor)
                {
                    state.appendCursors.set(container, index + 1);
                }
            }

            return segment;
        }

        // A named segment cannot key an array; the container coerces to a plain object, keeping any
        // numeric keys already placed as ordinary string keys.
        if (state.arrayNodes.has(container))
        {
            state.arrayNodes.delete(container);
            state.appendCursors.delete(container);
        }

        return segment;
    }

    /**
     * Descend into (or create) the child container at `key`. An existing container wins (its
     * array/object identity is preserved); a scalar or `File` already at `key` is replaced
     * last-write-wins.
     */
    private static descend(
        state: ExpansionState,
        container: Record<string, unknown>,
        key: string,
        childShouldBeArray: boolean
    ): Record<string, unknown>
    {
        const existing = container[key];

        if (BracketKeyExpander.isContainer(existing))
        {
            return existing;
        }

        const child = BracketKeyExpander.createContainer();

        if (childShouldBeArray)
        {
            state.arrayNodes.add(child);
            state.appendCursors.set(child, 0);
        }

        BracketKeyExpander.assignKey(container, key, child);
        return child;
    }

    /**
     * Collapse the built tree into its final form: array-marked containers become dense arrays
     * ordered by numeric key; object containers keep their keys. Leaf values (strings, `File`s)
     * pass through untouched.
     */
    private static materialise(state: ExpansionState, node: unknown): unknown
    {
        if (!BracketKeyExpander.isContainer(node))
        {
            return node;
        }

        if (state.arrayNodes.has(node))
        {
            const orderedKeys = Object.keys(node).sort(
                (left, right) => Number(left) - Number(right)
            );

            return orderedKeys.map((key) => BracketKeyExpander.materialise(state, node[key]));
        }

        for (const key of Object.keys(node))
        {
            BracketKeyExpander.assignKey(node, key, BracketKeyExpander.materialise(state, node[key]));
        }

        return node;
    }

    /**
     * Tokenise a key into its root plus bracket-group contents. Returns `null` for a malformed key
     * (anything that is not `root` followed by a contiguous run of `[...]` groups with no nested
     * or trailing junk), signalling the caller to keep the key verbatim.
     */
    private static parseKey(key: string): string[] | null
    {
        const firstBracket = key.indexOf("[");

        if (firstBracket === -1)
        {
            return [key];
        }

        const segments: string[] = [key.slice(0, firstBracket)];
        const remainder = key.slice(firstBracket);
        let cursor = 0;

        while (cursor < remainder.length)
        {
            if (remainder[cursor] !== "[")
            {
                return null;
            }

            const close = remainder.indexOf("]", cursor + 1);

            if (close === -1)
            {
                return null;
            }

            const content = remainder.slice(cursor + 1, close);

            if (content.includes("["))
            {
                return null;
            }

            segments.push(content);
            cursor = close + 1;
        }

        return segments;
    }

    private static assignKey(container: Record<string, unknown>, key: string, value: unknown): void
    {
        if (BracketKeyExpander.FORBIDDEN_SEGMENTS.has(key))
        {
            Object.defineProperty(container, key, {
                value: value,
                writable: true,
                enumerable: true,
                configurable: true,
            });

            return;
        }

        container[key] = value;
    }

    private static createContainer(): Record<string, unknown>
    {
        return Object.create(null) as Record<string, unknown>;
    }

    private static isContainer(value: unknown): value is Record<string, unknown>
    {
        return typeof value === "object" && value !== null && Object.getPrototypeOf(value) === null;
    }

    private static isArrayMarker(segment: string): boolean
    {
        return segment === "" || BracketKeyExpander.isArrayIndex(segment);
    }

    /**
     * Whether a segment is a canonical array index: ASCII digits with no leading zero, so `0`, `1`,
     * and `42` qualify but `01`, `00`, and `007` do not. A non-canonical numeric segment is treated
     * as a named object key — exactly like `1.5` or `-1` — so it coerces its container to a plain
     * object rather than silently producing a surprising multi-element array. Mirrors the ECMAScript
     * array-index rule: a key is an index only if stringifying its integer value yields the key back.
     */
    private static isArrayIndex(segment: string): boolean
    {
        if (/^\d+$/.test(segment) === false)
        {
            return false;
        }

        return segment === "0" || segment.startsWith("0") === false;
    }
}
