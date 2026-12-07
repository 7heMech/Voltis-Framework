import { InvalidAuthOptionError } from "@voltis/modules/Auth/Errors/InvalidAuthOptionError";
import { UnusableEmailAddressError } from "@voltis/modules/Auth/Errors/UnusableEmailAddressError";
import { UnusablePasswordError } from "@voltis/modules/Auth/Errors/UnusablePasswordError";
import { EmailAddressRule } from "@voltis/modules/Auth/Internal/EmailAddressRule";

/**
 * Reads what a call to the Auth module was given, as untyped input: an
 * app's request class is what checks a form, and a call can still be
 * handed anything by a JavaScript caller or through a cast.
 *
 * Each read takes `calledMethodName`, the Auth method the app called,
 * written as the app writes it, such as `Auth.changeEmail()` or
 * `context.auth.requestEmailChange()`. The error a read throws names
 * that method, so the app can tell which of its calls was given the
 * value.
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
     * Reads a true-or-false option the called method was given, and
     * answers `defaultValue` when its options leave the option out. Any
     * other value throws `InvalidAuthOptionError`, naming the method and
     * the option.
     */
    public static readBooleanOption(calledMethodName: string, options: unknown, optionName: string, defaultValue: boolean): boolean
    {
        const optionValue: unknown = AuthCallInput.ownValueOf(options, optionName);

        if (optionValue === undefined)
        {
            return defaultValue;
        }

        if (typeof optionValue !== "boolean")
        {
            throw new InvalidAuthOptionError(calledMethodName, optionName, "must be true or false when it is given.");
        }

        return optionValue;
    }

    /**
     * Reads the new email address the called method was given, and
     * answers it trimmed. A value that is not an address a user can
     * have throws `UnusableEmailAddressError`, naming the method.
     */
    public static readNewEmailAddress(calledMethodName: string, emailAddress: unknown): string
    {
        const normalisedAddress = EmailAddressRule.normalise(emailAddress);

        if (normalisedAddress === null)
        {
            throw new UnusableEmailAddressError(calledMethodName);
        }

        return normalisedAddress;
    }

    /**
     * Reads the new password the called method was given, and answers
     * it exactly as given, every space included. A value that is not
     * text, is empty or is not well-formed throws
     * `UnusablePasswordError`, naming the method.
     */
    public static readNewPassword(calledMethodName: string, password: unknown): string
    {
        if (typeof password !== "string" || password === "" || password.isWellFormed() === false)
        {
            throw new UnusablePasswordError(calledMethodName);
        }

        return password;
    }
}
