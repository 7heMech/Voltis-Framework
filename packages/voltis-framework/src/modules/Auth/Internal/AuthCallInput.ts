import { InvalidAuthOptionError } from "@voltis/modules/Auth/Errors/InvalidAuthOptionError";
import { UnusablePasswordError } from "@voltis/modules/Auth/Errors/UnusablePasswordError";

/**
 * Reads what a call to the Auth module was given, as untyped input: an
 * app's request class is what checks a form, and a call can still be
 * handed anything by a JavaScript caller or through a cast.
 */
export class AuthCallInput
{
    public static readonly displayName: string = "AuthCallInput";

    /**
     * An object's own property, or `undefined`: a value inherited from a
     * prototype is never read as input.
     */
    public static ownValueOf(holder: unknown, propertyName: string): unknown
    {
        return typeof holder === "object" && holder !== null && Object.hasOwn(holder, propertyName)
            ? Reflect.get(holder, propertyName)
            : undefined;
    }

    /**
     * A true-or-false option of `call`, or `defaultValue` when the
     * options leave it out. Anything else throws
     * `InvalidAuthOptionError`.
     */
    public static readBooleanOption(call: string, options: unknown, optionName: string, defaultValue: boolean): boolean
    {
        const optionValue: unknown = AuthCallInput.ownValueOf(options, optionName);

        if (optionValue === undefined)
        {
            return defaultValue;
        }

        if (typeof optionValue !== "boolean")
        {
            throw new InvalidAuthOptionError(call, optionName, "must be true or false when it is given.");
        }

        return optionValue;
    }

    /**
     * A new password as `call` was given it, kept exactly as given,
     * every space included. One that is not text, is empty or is not
     * well-formed throws `UnusablePasswordError`.
     */
    public static readNewPassword(call: string, password: unknown): string
    {
        if (typeof password !== "string" || password === "" || password.isWellFormed() === false)
        {
            throw new UnusablePasswordError(call);
        }

        return password;
    }
}
