/**
 * Thrown by {@link PrototypeSafeJson} under the `reject` action when a
 * parsed structure carries a prototype-pollution vector: an own
 * `__proto__` key, or a `constructor` key whose object value owns a
 * `prototype` key. A mechanism / library failure, so it extends
 * `Error` directly (per the Result-usage taxonomy) — callers at
 * transport boundaries map it to their own failure shape (an HTTP
 * layer would answer 400).
 *
 * Minification-safe: declares a static `displayName` and sets
 * `this.name`, so a mangled production bundle still surfaces a
 * readable identifier in error output.
 */
export class DangerousJsonKeyError extends Error
{
    public static readonly displayName: string = "DangerousJsonKeyError";

    /** The dangerous key itself: `__proto__` or `constructor`. */
    public readonly keyName: string;

    /** Dot-joined location of the offending key, rooted at `$`. */
    public readonly jsonPath: string;

    public constructor(keyName: string, jsonPath: string)
    {
        super(
            `The JSON value carries a dangerous '${keyName}' key at ${jsonPath} — an own ` +
            `__proto__ or constructor.prototype key becomes a prototype-pollution vector the ` +
            `moment the value is merged or deep-copied. Remove the key from the input, or ` +
            `sanitise with { dangerousKeys: 'strip' } where dropping it is acceptable.`
        );
        this.name = "DangerousJsonKeyError";
        this.keyName = keyName;
        this.jsonPath = jsonPath;
    }
}
