/**
 * Errors raised by {@link BracketKeyExpander}. These are mechanism / library failures — the
 * parser refusing a malformed-or-abusive input shape — not domain or application errors, so they
 * extend `Error` directly (per the Result-usage taxonomy) rather than `DomainException` /
 * `AppException`. The expander stays transport-agnostic and never throws an `HttpException`; the
 * HTTP layer catches these and maps them to a `400`.
 *
 * Minification-safe: each class declares a static `displayName` and sets `this.name`, so a mangled
 * production bundle still surfaces a readable identifier in error output.
 */
export class KeyExpansionError extends Error
{
    public static readonly displayName: string = "KeyExpansionError";

    public constructor(message: string)
    {
        super(message);
        this.name = "KeyExpansionError";
    }
}

/**
 * Thrown when a single key nests deeper than the configured `maxDepth` — the per-key nesting
 * denial-of-service guard. `key` is the offending input key, `depth` its segment count, and
 * `maxDepth` the configured ceiling.
 */
export class MaxNestingDepthExceededError extends KeyExpansionError
{
    public static override readonly displayName: string = "MaxNestingDepthExceededError";

    public readonly key: string;
    public readonly depth: number;
    public readonly maxDepth: number;

    public constructor(key: string, depth: number, maxDepth: number)
    {
        super(`Input key "${key}" nests ${depth} levels deep, exceeding the maximum of ${maxDepth}.`);
        this.name = "MaxNestingDepthExceededError";
        this.key = key;
        this.depth = depth;
        this.maxDepth = maxDepth;
    }
}

/**
 * Thrown when the number of input entries exceeds the configured `maxFields` — the breadth
 * denial-of-service guard. Bounds total array elements and output nodes as well as top-level keys.
 */
export class MaxFieldCountExceededError extends KeyExpansionError
{
    public static override readonly displayName: string = "MaxFieldCountExceededError";

    public readonly maxFields: number;

    public constructor(maxFields: number)
    {
        super(`Input has more than the maximum of ${maxFields} fields.`);
        this.name = "MaxFieldCountExceededError";
        this.maxFields = maxFields;
    }
}
