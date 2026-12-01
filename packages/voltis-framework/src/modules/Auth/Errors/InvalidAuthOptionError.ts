import { AuthError } from "@voltis/modules/Auth/Errors/AuthError";

/**
 * Thrown by a call to the Auth module when one of the options it was
 * given is not a value that option takes, such as a `hardDelete` that
 * is neither true nor false. It is decided before anything is read or
 * changed.
 */
export class InvalidAuthOptionError extends AuthError
{
    public static override readonly displayName: string = "InvalidAuthOptionError";

    public override readonly code = "auth-invalid-option" as const;

    /** The call that was given the option, such as `Auth.deleteUser()`. */
    public readonly call: string;

    public readonly optionName: string;

    public constructor(call: string, optionName: string, requirement: string, options?: { cause?: unknown })
    {
        super(`${call} was given an \`${optionName}\` option it cannot use: it ${requirement}`, options);
        this.name = "InvalidAuthOptionError";
        this.call = call;
        this.optionName = optionName;
    }
}
