import { SessionError } from "@voltis/modules/Session/Errors/SessionError";

/**
 * Thrown by `SessionSchema.define()` when a schema cannot be declared: a
 * namespace or a stored name that is not a plain name, or two entries
 * that would be stored under one key. It is thrown as the declaring file
 * loads, so a mistake fails the boot.
 */
export class SessionSchemaError extends SessionError
{
    public static override readonly displayName: string = "SessionSchemaError";

    public override readonly code = "session-schema-invalid" as const;

    public readonly namespace: string;

    public constructor(namespace: string, problemDescription: string, options?: { cause?: unknown })
    {
        super(`The session schema '${namespace}' cannot be declared: ${problemDescription}`, options);
        this.name = "SessionSchemaError";
        this.namespace = namespace;
    }
}
