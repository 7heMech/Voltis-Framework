import {
    deleteAtPath,
    expandWildcardPath,
    readAtPath,
    setAtPath,
} from "@voltis/modules/Validation/Normalisation/pathMutation";

/**
 * Fluent builder for shaping the raw request body inside
 * `RequestValidation.prepare(rawData)`. Returned by
 * `this.normalise(rawData)`.
 *
 * The builder is **thenable** — returning it from an `async` method (or
 * `await`-ing it) implicitly triggers `.toResult()`. The explicit
 * `.toResult()` terminator is also available for callers that need the
 * data mid-chain. Either way, operations apply exactly once: the result
 * is memoised so awaiting the same builder twice does not double-apply.
 *
 * ```ts
 * public override async prepare(rawData: unknown): Promise<unknown>
 * {
 *     return this.normalise(rawData)
 *         .trim('title', 'location', 'attendees.*.email')
 *         .toLowerCase('attendees.*.email');
 * }
 * ```
 *
 * ## Defensive defaults (shared across every chain method)
 *
 * - Missing path / undefined parent → silent no-op.
 * - Wildcard target is `null`, `undefined`, or a non-array → silent no-op.
 * - Path crosses a primitive → silent no-op.
 * - Input to `normalise()` that is not a plain object → wrapped to `{}`.
 *   The original `rawData` reference is never mutated; the builder
 *   operates on a `structuredClone` of the input.
 *
 * ## Wildcard semantics
 *
 * A `*` segment expands to every index of the array at that position
 * and only spans a single segment — `attendees.*.email` matches
 * `attendees.0.email` but `attendees.*` does NOT match
 * `attendees.0.email`. Wildcards can stack: `groups.*.members.*.name`.
 * The post-wildcard suffix is appended verbatim, so write-side ops
 * (`set`, `default`, `rename`'s `toPath`) can address keys that do
 * not yet exist on each matched element.
 *
 * `rename`'s `fromPath` and `toPath` are the only chain inputs that
 * do **not** accept wildcards — the one-to-many mapping would be
 * ambiguous without an explicit zip/cross-product rule and is
 * deferred to a follow-up if real demand emerges.
 */
export class DataNormaliser implements PromiseLike<unknown>
{
    private readonly initialData: Record<string, unknown>;
    private readonly operations: NormaliseOperation[] = [];
    private result: Promise<unknown> | null = null;

    public constructor(rawData: unknown)
    {
        const coerced = coerceToObject(rawData);
        this.initialData = structuredClone(coerced);
    }

    /**
     * Strip leading and trailing whitespace at each path. No-op on
     * non-strings.
     */
    public trim(...paths: string[]): this
    {
        return this.pushOperation({ type: "trim", paths });
    }

    /**
     * Replace runs of whitespace (including tabs and newlines) with a
     * single space at each path. Often chained after `.trim()` to
     * produce a canonical single-spaced form. No-op on non-strings.
     */
    public collapseWhitespace(...paths: string[]): this
    {
        return this.pushOperation({ type: "collapseWhitespace", paths });
    }

    /**
     * Lowercase the string at each path (matches `String.prototype.toLowerCase`).
     * Named `toLowerCase` rather than `lowercase` to line up with the other
     * `to*` coercion methods on the builder. No-op on non-strings.
     */
    public toLowerCase(...paths: string[]): this
    {
        return this.pushOperation({ type: "toLowerCase", paths });
    }

    /**
     * Uppercase the string at each path (matches `String.prototype.toUpperCase`).
     * Named `toUpperCase` rather than `uppercase` for symmetry with the other
     * `to*` coercion methods. No-op on non-strings.
     */
    public toUpperCase(...paths: string[]): this
    {
        return this.pushOperation({ type: "toUpperCase", paths });
    }

    /**
     * Split the string at `path` by `separator`. Each piece is trimmed
     * and empty pieces are dropped, so `"a, b ,c"` becomes
     * `["a", "b", "c"]`. No-op on non-strings; the helper does **not**
     * accept multi-path varargs because the separator typically differs
     * per call.
     */
    public split(path: string, separator: string | RegExp): this
    {
        return this.pushOperation({ type: "split", path, separator });
    }

    /**
     * Coerce string values to numbers via `Number(value)`. Leaves
     * unparseable strings (`Number(...)` is `NaN`), whitespace-only
     * strings, and non-string values untouched so that the schema's
     * `v.number()` rule produces a clean error rather than `NaN`.
     */
    public toNumber(...paths: string[]): this
    {
        return this.pushOperation({ type: "toNumber", paths });
    }

    /**
     * Coerce to integer. Strings go through `parseInt(value, 10)`,
     * existing numbers are truncated via `Math.trunc`. `NaN` and
     * `±Infinity` pass through unchanged so the schema can still
     * reject them; unparseable strings are likewise left alone.
     */
    public toInteger(...paths: string[]): this
    {
        return this.pushOperation({ type: "toInteger", paths });
    }

    /**
     * Conservative string → boolean coercion: `"true"`, `"1"`, `"yes"`,
     * `"on"` (case-insensitive, trimmed) become `true`; `"false"`,
     * `"0"`, `"no"`, `"off"`, `""` become `false`. Existing booleans
     * pass through. Anything else is left as-is so the schema can
     * reject it.
     */
    public toBoolean(...paths: string[]): this
    {
        return this.pushOperation({ type: "toBoolean", paths });
    }

    /**
     * Coerce strings to `Date` only when `new Date(value)` produces a
     * valid date (`!isNaN(date.getTime())`). Invalid strings, existing
     * `Date` instances, and non-string values pass through untouched.
     */
    public toDate(...paths: string[]): this
    {
        return this.pushOperation({ type: "toDate", paths });
    }

    /**
     * Dedupe the array at `path` using `Set`-style identity equality
     * (`NaN` is deduped with itself, distinct object references are
     * preserved). For deep structural equality on object/array
     * elements, fall back to `.transform(path, fn)`. No-op on
     * non-arrays.
     */
    public unique(path: string): this
    {
        return this.pushOperation({ type: "unique", path });
    }

    /**
     * Set `value` at `path` only when the current value is strictly
     * `undefined` and the parent object exists. Does **not** auto-
     * create intermediate containers — use `.set(...)` when you need
     * to force-write through a missing prefix.
     *
     * Specifically does **not** fill `null`, `0`, `""`, or `false`;
     * those are present values, not missing ones.
     */
    public default(path: string, value: unknown): this
    {
        return this.pushOperation({ type: "default", path, value });
    }

    /**
     * Overwrite the value at `path` unconditionally. Auto-creates
     * intermediate plain-object segments when missing; never auto-
     * creates arrays (`set('arr.0.x', ...)` is a no-op when `arr` is
     * absent). Wildcards are supported in the prefix — the value is
     * written at every concrete match.
     */
    public set(path: string, value: unknown): this
    {
        return this.pushOperation({ type: "set", path, value });
    }

    /**
     * Delete the key at each path. No-op when the key is already
     * absent. Wildcards are supported.
     */
    public remove(...paths: string[]): this
    {
        return this.pushOperation({ type: "remove", paths });
    }

    /**
     * Move the value from `fromPath` to `toPath` and delete `fromPath`.
     * No-op when `fromPath` is missing. `toPath` follows `.set()`
     * semantics (auto-creates intermediate plain objects). Wildcards
     * are not supported on either argument in this MVP — the one-to-
     * many mapping is ambiguous without an explicit zip rule.
     */
    public rename(fromPath: string, toPath: string): this
    {
        return this.pushOperation({ type: "rename", fromPath, toPath });
    }

    /**
     * Escape hatch. `fn` receives the current value at each matching
     * concrete path; the return value (awaited if a `Promise`) replaces
     * it. Skipped when the value at the path is `undefined` so the
     * builder does not call `fn` against a missing field — explicitly
     * fill with `.default()` first when you want `fn` to run unconditionally.
     */
    public transform(path: string, fn: TransformFunction): this
    {
        return this.pushOperation({ type: "transform", path, fn });
    }

    /**
     * Apply every queued operation in declared order and return the
     * resulting payload. Memoised — calling `toResult()` (or awaiting
     * the builder via `then`) twice resolves to the same payload
     * without re-applying operations.
     */
    public async toResult(): Promise<unknown>
    {
        if (this.result === null)
        {
            this.result = this.runOperations();
        }

        return this.result;
    }

    /**
     * `PromiseLike` integration so `await builder` and
     * `return this.normalise(...)` from an async `prepare()` resolve
     * to the prepared payload directly. Delegates to `toResult()` and
     * inherits its memoisation.
     */
    public then<FulfilledType = unknown, RejectedType = never>(
        onFulfilled?: ((value: unknown) => FulfilledType | PromiseLike<FulfilledType>) | null,
        onRejected?: ((reason: unknown) => RejectedType | PromiseLike<RejectedType>) | null,
    ): PromiseLike<FulfilledType | RejectedType>
    {
        return this.toResult().then(onFulfilled, onRejected);
    }

    private pushOperation(operation: NormaliseOperation): this
    {
        if (this.result !== null)
        {
            throw new Error(
                "DataNormaliser: cannot add operations after the chain has been resolved. " +
                "Call chain methods before `await`/`.toResult()`, or build a new normaliser.",
            );
        }

        this.operations.push(operation);
        return this;
    }

    private async runOperations(): Promise<unknown>
    {
        for (const operation of this.operations)
        {
            await this.applyOperation(operation);
        }

        return this.initialData;
    }

    private async applyOperation(operation: NormaliseOperation): Promise<void>
    {
        switch (operation.type)
        {
            case "trim":
                this.applyStringOperation(operation.paths, trimString);
                return;
            case "collapseWhitespace":
                this.applyStringOperation(operation.paths, collapseWhitespace);
                return;
            case "toLowerCase":
                this.applyStringOperation(operation.paths, lowercaseString);
                return;
            case "toUpperCase":
                this.applyStringOperation(operation.paths, uppercaseString);
                return;
            case "split":
                this.applySplit(operation.path, operation.separator);
                return;
            case "toNumber":
                this.applyValueOperation(operation.paths, coerceToNumber);
                return;
            case "toInteger":
                this.applyValueOperation(operation.paths, coerceToInteger);
                return;
            case "toBoolean":
                this.applyValueOperation(operation.paths, coerceToBoolean);
                return;
            case "toDate":
                this.applyValueOperation(operation.paths, coerceToDate);
                return;
            case "unique":
                this.applyUnique(operation.path);
                return;
            case "default":
                this.applyDefault(operation.path, operation.value);
                return;
            case "set":
                this.applySet(operation.path, operation.value);
                return;
            case "remove":
                this.applyRemove(operation.paths);
                return;
            case "rename":
                this.applyRename(operation.fromPath, operation.toPath);
                return;
            case "transform":
                await this.applyTransform(operation.path, operation.fn);
                return;
        }
    }

    private applyStringOperation(
        paths: readonly string[],
        operation: (value: string) => string,
    ): void
    {
        for (const pattern of paths)
        {
            for (const concretePath of expandWildcardPath(this.initialData, pattern))
            {
                const current = readAtPath(this.initialData, concretePath);

                if (typeof current === "string")
                {
                    setAtPath(this.initialData, concretePath, operation(current));
                }
            }
        }
    }

    private applyValueOperation(
        paths: readonly string[],
        operation: (value: unknown) => unknown,
    ): void
    {
        for (const pattern of paths)
        {
            for (const concretePath of expandWildcardPath(this.initialData, pattern))
            {
                const current = readAtPath(this.initialData, concretePath);
                const next = operation(current);

                if (!Object.is(current, next))
                {
                    setAtPath(this.initialData, concretePath, next);
                }
            }
        }
    }

    private applySplit(path: string, separator: string | RegExp): void
    {
        for (const concretePath of expandWildcardPath(this.initialData, path))
        {
            const current = readAtPath(this.initialData, concretePath);

            if (typeof current !== "string")
            {
                continue;
            }

            const pieces = current
                .split(separator)
                .map(piece => piece.trim())
                .filter(piece => piece !== "");

            setAtPath(this.initialData, concretePath, pieces);
        }
    }

    private applyUnique(path: string): void
    {
        for (const concretePath of expandWildcardPath(this.initialData, path))
        {
            const current = readAtPath(this.initialData, concretePath);

            if (!Array.isArray(current))
            {
                continue;
            }

            setAtPath(this.initialData, concretePath, Array.from(new Set(current)));
        }
    }

    private applyDefault(path: string, value: unknown): void
    {
        if (path.includes("*"))
        {
            for (const concretePath of expandWildcardPath(this.initialData, path))
            {
                const current = readAtPath(this.initialData, concretePath);

                if (current === undefined)
                {
                    setAtPath(this.initialData, concretePath, value);
                }
            }

            return;
        }

        // Non-wildcard path: only fill when the parent object exists.
        // `setAtPath` would otherwise auto-create the prefix, which is
        // the wrong semantic for `default` (we only want to fill an
        // explicitly-missing leaf, not invent a container).
        const segments = path.split(".");
        const leafKey = segments[segments.length - 1];

        if (leafKey === undefined || leafKey === "")
        {
            return;
        }

        const parentPath = segments.slice(0, -1).join(".");
        const parent = parentPath === ""
            ? this.initialData
            : readAtPath(this.initialData, parentPath);

        if (parent === null || typeof parent !== "object" || Array.isArray(parent))
        {
            return;
        }

        if (!Object.hasOwn(parent, leafKey) || (parent as Record<string, unknown>)[leafKey] === undefined)
        {
            setAtPath(this.initialData, path, value);
        }
    }

    private applySet(path: string, value: unknown): void
    {
        if (path.includes("*"))
        {
            for (const concretePath of expandWildcardPath(this.initialData, path))
            {
                setAtPath(this.initialData, concretePath, value);
            }

            return;
        }

        setAtPath(this.initialData, path, value);
    }

    private applyRemove(paths: readonly string[]): void
    {
        for (const pattern of paths)
        {
            if (pattern.includes("*"))
            {
                for (const concretePath of expandWildcardPath(this.initialData, pattern))
                {
                    deleteAtPath(this.initialData, concretePath);
                }

                continue;
            }

            deleteAtPath(this.initialData, pattern);
        }
    }

    private applyRename(fromPath: string, toPath: string): void
    {
        if (fromPath === toPath)
        {
            return;
        }

        const current = readAtPath(this.initialData, fromPath);

        if (current === undefined)
        {
            return;
        }

        const written = setAtPath(this.initialData, toPath, current);

        if (written)
        {
            deleteAtPath(this.initialData, fromPath);
        }
    }

    private async applyTransform(path: string, fn: TransformFunction): Promise<void>
    {
        for (const concretePath of expandWildcardPath(this.initialData, path))
        {
            const current = readAtPath(this.initialData, concretePath);

            if (current === undefined)
            {
                continue;
            }

            const next = await fn(current);
            setAtPath(this.initialData, concretePath, next);
        }
    }
}

type TransformFunction = (value: unknown) => unknown | Promise<unknown>;

type NormaliseOperation =
    | { type: "trim";               paths: readonly string[] }
    | { type: "collapseWhitespace"; paths: readonly string[] }
    | { type: "toLowerCase";        paths: readonly string[] }
    | { type: "toUpperCase";        paths: readonly string[] }
    | { type: "split";              path: string; separator: string | RegExp }
    | { type: "toNumber";           paths: readonly string[] }
    | { type: "toInteger";          paths: readonly string[] }
    | { type: "toBoolean";          paths: readonly string[] }
    | { type: "toDate";             paths: readonly string[] }
    | { type: "unique";             path: string }
    | { type: "default";            path: string; value: unknown }
    | { type: "set";                path: string; value: unknown }
    | { type: "remove";             paths: readonly string[] }
    | { type: "rename";             fromPath: string; toPath: string }
    | { type: "transform";          path: string; fn: TransformFunction };

function coerceToObject(rawData: unknown): Record<string, unknown>
{
    if (rawData === null || rawData === undefined)
    {
        return {};
    }

    if (typeof rawData !== "object" || Array.isArray(rawData))
    {
        return {};
    }

    return rawData as Record<string, unknown>;
}

function trimString(value: string): string
{
    return value.trim();
}

function collapseWhitespace(value: string): string
{
    return value.replace(/\s+/g, " ");
}

function lowercaseString(value: string): string
{
    return value.toLowerCase();
}

function uppercaseString(value: string): string
{
    return value.toUpperCase();
}

function coerceToNumber(value: unknown): unknown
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
    return Number.isNaN(parsed) ? value : parsed;
}

function coerceToInteger(value: unknown): unknown
{
    if (typeof value === "string")
    {
        if (value.trim() === "")
        {
            return value;
        }

        const parsed = parseInt(value, 10);
        return Number.isNaN(parsed) ? value : parsed;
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

const TRUE_STRINGS = new Set(["true", "1", "yes", "on"]);
const FALSE_STRINGS = new Set(["false", "0", "no", "off", ""]);

function coerceToBoolean(value: unknown): unknown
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

    if (TRUE_STRINGS.has(key))
    {
        return true;
    }

    if (FALSE_STRINGS.has(key))
    {
        return false;
    }

    return value;
}

function coerceToDate(value: unknown): unknown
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
