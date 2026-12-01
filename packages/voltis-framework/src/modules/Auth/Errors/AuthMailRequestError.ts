import { AuthError } from "@voltis/modules/Auth/Errors/AuthError";

/**
 * Thrown by the job that sends a queued auth email when the row it was
 * handed is not what the framework queues: its kind is not an auth
 * email, or its user id is not one the users table's key can hold. A
 * queue's rows are stored outside the process, so they are read as
 * untrusted, and a row that does not pass is never acted on.
 *
 * The message names the field and never repeats what it held.
 */
export class AuthMailRequestError extends AuthError
{
    public static override readonly displayName: string = "AuthMailRequestError";

    public override readonly code = "auth-mail-request-invalid" as const;

    /** The field of the job's payload that could not be used: `payload`, `kind` or `userId`. */
    public readonly field: "payload" | "kind" | "userId";

    public constructor(field: "payload" | "kind" | "userId", problemDescription: string, options?: { cause?: unknown })
    {
        super(`A queued auth email cannot be sent: its ${field} ${problemDescription}`, options);
        this.name = "AuthMailRequestError";
        this.field = field;
    }
}
