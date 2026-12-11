import { AuthMailKind } from "#voltis/modules/Auth/Enums/AuthMailKind";
import { AuthMailRequestError } from "#voltis/modules/Auth/Errors/AuthMailRequestError";
import { AuthValueDomain } from "#voltis/modules/Auth/Internal/AuthValueDomain";
import { EmailAddressRule } from "#voltis/modules/Auth/Internal/EmailAddressRule";
import type { UsersTable } from "#voltis/modules/Auth/Internal/UsersTable";
import { AuthMailProtocol } from "#voltis/modules/Auth/Mail/AuthMailProtocol";
import type { SendAuthMailRequest } from "#voltis/modules/Auth/Types/SendAuthMailRequest";

/**
 * Reads what a queued auth email's job was handed. A queue's rows are
 * kept outside the process, so the payload is judged as untrusted: the
 * kind must be one of auth's emails and the user id one the users
 * table's key can hold. The notice of a changed address must also hold
 * two addresses a user can have and the time of the change. What is
 * acted on is rebuilt from those fields, so nothing else in the row
 * reaches the sender.
 */
export class SendAuthMailRequestReader
{
    public static readonly displayName: string = "SendAuthMailRequestReader";

    public static read(payload: unknown, usersTable: UsersTable): SendAuthMailRequest
    {
        if (typeof payload !== "object" || payload === null || Array.isArray(payload))
        {
            throw new AuthMailRequestError("payload", "is not an object.");
        }

        const kind: unknown = SendAuthMailRequestReader.ownValueOf(payload, "kind");
        const userId: unknown = SendAuthMailRequestReader.ownValueOf(payload, "userId");

        if (AuthMailProtocol.isMailKind(kind) === false)
        {
            throw new AuthMailRequestError("kind", "names no auth email.");
        }

        if (usersTable.isReadableId(userId) === false)
        {
            throw new AuthMailRequestError("userId", "is not an id the users table's key can hold.");
        }

        if (kind !== AuthMailKind.EmailChangeNotice)
        {
            return { kind: kind, userId: userId };
        }

        const previousEmail = EmailAddressRule.normalise(SendAuthMailRequestReader.ownValueOf(payload, "previousEmail"));
        const newEmail = EmailAddressRule.normalise(SendAuthMailRequestReader.ownValueOf(payload, "newEmail"));
        const changedAtMs: unknown = SendAuthMailRequestReader.ownValueOf(payload, "changedAtMs");

        if (previousEmail === null)
        {
            throw new AuthMailRequestError("previousEmail", "is not an email address a user can have.");
        }

        if (newEmail === null)
        {
            throw new AuthMailRequestError("newEmail", "is not an email address a user can have.");
        }

        if (typeof changedAtMs !== "number"
            || Number.isSafeInteger(changedAtMs) === false
            || changedAtMs < 0
            || changedAtMs > AuthValueDomain.MAXIMUM_EPOCH_MS)
        {
            throw new AuthMailRequestError("changedAtMs", "is not a time in milliseconds since the Unix epoch.");
        }

        return { kind: kind, userId: userId, previousEmail: previousEmail, newEmail: newEmail, changedAtMs: changedAtMs };
    }

    private static ownValueOf(payload: object, propertyName: string): unknown
    {
        return Object.hasOwn(payload, propertyName) ? Reflect.get(payload, propertyName) : undefined;
    }
}
