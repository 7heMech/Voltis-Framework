import { SessionError } from "@voltis/modules/Session/Errors/SessionError";

/**
 * Thrown when a value cannot be stored in a session, naming where in the
 * value and why, never the value itself. A session holds plain data and
 * temporal values: anything else could not be stored, or would come back
 * changed.
 */
export class SessionValueError extends SessionError
{
    public static override readonly displayName: string = "SessionValueError";

    public override readonly code = "session-value-invalid" as const;

    /** The key the value was being stored under, such as `cart.items`. */
    public readonly storedKey: string;

    /** Where in the value, such as `cart.items[2].price`. */
    public readonly path: string;

    /** The plain-data codec's reason, or an extension's own. */
    public readonly reason: string;

    /** The sentence that says why, as the message ends. */
    public readonly description: string;

    public constructor(storedKey: string, path: string, reason: string, description: string, options?: { cause?: unknown })
    {
        super(`A session cannot store ${path}: ${description}`, options);
        this.name = "SessionValueError";
        this.storedKey = storedKey;
        this.path = path;
        this.reason = reason;
        this.description = description;
    }
}
