import { SessionError } from "@voltis/modules/Session/Errors/SessionError";

/**
 * Thrown when application code hands `context.session` a key whose
 * stored name begins with `$`. Those names are the framework's own
 * values, such as the CSRF token, and a key made by
 * `SessionSchema.define()` can never have one, so this is a key built
 * by hand.
 */
export class SessionReservedKeyError extends SessionError
{
    public static override readonly displayName: string = "SessionReservedKeyError";

    public override readonly code = "session-key-reserved" as const;

    public readonly storedKey: string;

    public constructor(storedKey: string, options?: { cause?: unknown })
    {
        super(
            `The session key '${storedKey}' cannot be used: a stored key that begins with '$' names one of the ` +
            "framework's own values. Declare the values a module keeps with SessionSchema.define(), and use the keys it hands back.",
            options
        );
        this.name = "SessionReservedKeyError";
        this.storedKey = storedKey;
    }
}
