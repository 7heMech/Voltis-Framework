import { AuthError } from "@voltis/modules/Auth/Errors/AuthError";

/**
 * Thrown by `Auth.configure()` when what it is given as its `mail`
 * cannot be used: it is not an object, it has a key that names no auth
 * email, or a value is not a mail class that extends the framework's
 * base for that email.
 *
 * TypeScript refuses these where the call is written. This is what a
 * JavaScript caller, or a class passed through a cast, meets as the app
 * boots.
 */
export class AuthMailClassError extends AuthError
{
    public static override readonly displayName: string = "AuthMailClassError";

    public override readonly code = "auth-mail-class" as const;

    /**
     * The key of the `mail` object the problem is with, such as
     * `passwordReset`, or `null` when it is with the object as a whole.
     */
    public readonly declarationKey: string | null;

    public constructor(declarationKey: string | null, problemDescription: string, options?: { cause?: unknown })
    {
        super(`The mail classes given to Auth.configure() cannot be used: ${problemDescription}`, options);
        this.name = "AuthMailClassError";
        this.declarationKey = declarationKey;
    }
}
