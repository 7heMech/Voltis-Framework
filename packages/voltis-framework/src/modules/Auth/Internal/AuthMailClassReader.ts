import type { AuthMailKind } from "#voltis/modules/Auth/Enums/AuthMailKind";
import { AuthMailClassError } from "#voltis/modules/Auth/Errors/AuthMailClassError";
import { AuthCallInput } from "#voltis/modules/Auth/Internal/AuthCallInput";
import { AuthMailProtocol } from "#voltis/modules/Auth/Mail/AuthMailProtocol";
import type { MailClass } from "#voltis/modules/Mail/Types/MailClass";

/**
 * Reads the `mail` object an app gives `Auth.configure()`, as untyped
 * input: each class is checked against the framework's base for its
 * email by the brand that base carries, never by its name. A class
 * that is left out is not an error here, since an app may send only
 * some of auth's emails.
 */
export class AuthMailClassReader
{
    public static readonly displayName: string = "AuthMailClassReader";

    public static read(declaredMail: unknown): ReadonlyMap<AuthMailKind, MailClass>
    {
        const mailClasses = new Map<AuthMailKind, MailClass>();

        if (declaredMail === undefined)
        {
            return mailClasses;
        }

        if (typeof declaredMail !== "object" || declaredMail === null || Array.isArray(declaredMail))
        {
            throw new AuthMailClassError(
                null,
                "`mail` must be an object that names a mail class for each auth email the app sends, as in " +
                "{ passwordReset: ResetPasswordMail }."
            );
        }

        const declarationKeys = AuthMailProtocol.KINDS.map((mailKind) => AuthMailProtocol.declarationKeyOf(mailKind));

        for (const givenKey of Object.keys(declaredMail))
        {
            if (declarationKeys.includes(givenKey) === false)
            {
                throw new AuthMailClassError(
                    givenKey,
                    `\`mail.${givenKey}\` names no auth email. The emails are: ${declarationKeys.join(", ")}.`
                );
            }
        }

        for (const mailKind of AuthMailProtocol.KINDS)
        {
            const declarationKey = AuthMailProtocol.declarationKeyOf(mailKind);
            // Read as an own property, as the check of names above reads
            // the keys, so a class on the object's prototype is never
            // taken for one the app named.
            const givenClass: unknown = AuthCallInput.ownValueOf(declaredMail, declarationKey);

            if (givenClass === undefined)
            {
                continue;
            }

            if (AuthMailProtocol.isMailClassOfKind(givenClass, mailKind) === false)
            {
                throw new AuthMailClassError(
                    declarationKey,
                    `\`mail.${declarationKey}\` must be a mail class that extends ${AuthMailProtocol.baseClassNameOf(mailKind)} ` +
                    "from 'voltis/auth': the class itself, never an instance of it."
                );
            }

            mailClasses.set(mailKind, givenClass as MailClass);
        }

        return mailClasses;
    }
}
