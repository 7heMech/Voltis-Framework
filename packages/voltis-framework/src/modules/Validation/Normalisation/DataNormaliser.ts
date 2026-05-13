import { PathMutator } from "@voltis/modules/Validation/Normalisation/PathMutator";
import type {
    NormaliseOperation,
    TransformFunction,
} from "@voltis/modules/Validation/Normalisation/Types/NormaliseOperation";
import { ValueCoercer } from "@voltis/modules/Validation/Normalisation/ValueCoercer";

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
    /**
     * Regex shared by `collapseWhitespace`. Kept as a class-level
     * constant so the runtime can intern it once rather than
     * recompiling on every chain method invocation.
     */
    private static readonly WHITESPACE_RUN_PATTERN: RegExp = /\s+/g;

    private readonly initialData: Record<string, unknown>;
    private readonly operations: NormaliseOperation[] = [];
    private result: Promise<unknown> | null = null;

    public constructor(rawData: unknown)
    {
        this.initialData = structuredClone(ValueCoercer.toPlainObject(rawData));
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
     * Coerce to integer. Strings go through `Number(value)` and the
     * result is truncated with `Math.trunc`; existing numbers are
     * truncated directly. `NaN` and `±Infinity` pass through unchanged,
     * and strings that do not fully parse (e.g. `"42abc"`) are left
     * untouched so the schema can produce a clean error referencing
     * the actual input — `parseInt` would partial-parse those and
     * silently feed `42` to the schema. Consistent with `.toNumber()`
     * in strictness.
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
     * preserved). Intended for primitive arrays — tags, ids, strings
     * split out of a CSV — where set identity is the right semantic
     * and the operation stays O(n). No-op on non-arrays.
     *
     * For arrays of **objects** prefer the schema-side
     * `v.array(...).unique()` (deep equality by default, plus
     * `.unique(selector)` for projection and `.unique({ compare })`
     * for a custom predicate). Schema-side dedupe raises a
     * `ValidationException` on duplicates rather than silently
     * dropping them, which is the safer default when you can't tell
     * which duplicate the client meant to keep.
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
                this.applyStringOperation(operation.paths, DataNormaliser.trimString);
                return;
            case "collapseWhitespace":
                this.applyStringOperation(operation.paths, DataNormaliser.collapseWhitespaceRuns);
                return;
            case "toLowerCase":
                this.applyStringOperation(operation.paths, DataNormaliser.lowerCaseString);
                return;
            case "toUpperCase":
                this.applyStringOperation(operation.paths, DataNormaliser.upperCaseString);
                return;
            case "split":
                this.applySplit(operation.path, operation.separator);
                return;
            case "toNumber":
                this.applyValueOperation(operation.paths, ValueCoercer.toNumber);
                return;
            case "toInteger":
                this.applyValueOperation(operation.paths, ValueCoercer.toInteger);
                return;
            case "toBoolean":
                this.applyValueOperation(operation.paths, ValueCoercer.toBoolean);
                return;
            case "toDate":
                this.applyValueOperation(operation.paths, ValueCoercer.toDate);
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
            for (const concretePath of PathMutator.expandWildcardPath(this.initialData, pattern))
            {
                const current = PathMutator.readAtPath(this.initialData, concretePath);

                if (typeof current === "string")
                {
                    PathMutator.setAtPath(this.initialData, concretePath, operation(current));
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
            for (const concretePath of PathMutator.expandWildcardPath(this.initialData, pattern))
            {
                const current = PathMutator.readAtPath(this.initialData, concretePath);
                const next = operation(current);

                if (!Object.is(current, next))
                {
                    PathMutator.setAtPath(this.initialData, concretePath, next);
                }
            }
        }
    }

    private applySplit(path: string, separator: string | RegExp): void
    {
        for (const concretePath of PathMutator.expandWildcardPath(this.initialData, path))
        {
            const current = PathMutator.readAtPath(this.initialData, concretePath);

            if (typeof current !== "string")
            {
                continue;
            }

            const pieces = current
                .split(separator)
                .map(piece => piece.trim())
                .filter(piece => piece !== "");

            PathMutator.setAtPath(this.initialData, concretePath, pieces);
        }
    }

    private applyUnique(path: string): void
    {
        for (const concretePath of PathMutator.expandWildcardPath(this.initialData, path))
        {
            const current = PathMutator.readAtPath(this.initialData, concretePath);

            if (!Array.isArray(current))
            {
                continue;
            }

            PathMutator.setAtPath(this.initialData, concretePath, Array.from(new Set(current)));
        }
    }

    private applyDefault(path: string, value: unknown): void
    {
        if (path.includes("*"))
        {
            for (const concretePath of PathMutator.expandWildcardPath(this.initialData, path))
            {
                const current = PathMutator.readAtPath(this.initialData, concretePath);

                if (current === undefined)
                {
                    PathMutator.setAtPath(this.initialData, concretePath, value);
                }
            }

            return;
        }

        // Non-wildcard path: only fill when the parent object exists.
        // `setAtPath` would otherwise auto-create the prefix, which is
        // the wrong semantic for `default` — we only want to fill an
        // explicitly-missing leaf, not invent a container.
        const segments = path.split(".");
        const leafKey = segments[segments.length - 1];

        if (leafKey === undefined || leafKey === "")
        {
            return;
        }

        const parentPath = segments.slice(0, -1).join(".");
        const parent = parentPath === ""
            ? this.initialData
            : PathMutator.readAtPath(this.initialData, parentPath);

        if (parent === null || typeof parent !== "object" || Array.isArray(parent))
        {
            return;
        }

        if (!Object.hasOwn(parent, leafKey) || (parent as Record<string, unknown>)[leafKey] === undefined)
        {
            PathMutator.setAtPath(this.initialData, path, value);
        }
    }

    private applySet(path: string, value: unknown): void
    {
        if (path.includes("*"))
        {
            for (const concretePath of PathMutator.expandWildcardPath(this.initialData, path))
            {
                PathMutator.setAtPath(this.initialData, concretePath, value);
            }

            return;
        }

        PathMutator.setAtPath(this.initialData, path, value);
    }

    private applyRemove(paths: readonly string[]): void
    {
        for (const pattern of paths)
        {
            if (pattern.includes("*"))
            {
                for (const concretePath of PathMutator.expandWildcardPath(this.initialData, pattern))
                {
                    PathMutator.deleteAtPath(this.initialData, concretePath);
                }

                continue;
            }

            PathMutator.deleteAtPath(this.initialData, pattern);
        }
    }

    private applyRename(fromPath: string, toPath: string): void
    {
        if (fromPath === toPath)
        {
            return;
        }

        const current = PathMutator.readAtPath(this.initialData, fromPath);

        if (current === undefined)
        {
            return;
        }

        const written = PathMutator.setAtPath(this.initialData, toPath, current);

        if (written)
        {
            PathMutator.deleteAtPath(this.initialData, fromPath);
        }
    }

    private async applyTransform(path: string, fn: TransformFunction): Promise<void>
    {
        for (const concretePath of PathMutator.expandWildcardPath(this.initialData, path))
        {
            const current = PathMutator.readAtPath(this.initialData, concretePath);

            if (current === undefined)
            {
                continue;
            }

            const next = await fn(current);
            PathMutator.setAtPath(this.initialData, concretePath, next);
        }
    }

    private static trimString(value: string): string
    {
        return value.trim();
    }

    private static collapseWhitespaceRuns(value: string): string
    {
        return value.replace(DataNormaliser.WHITESPACE_RUN_PATTERN, " ");
    }

    private static lowerCaseString(value: string): string
    {
        return value.toLowerCase();
    }

    private static upperCaseString(value: string): string
    {
        return value.toUpperCase();
    }
}
