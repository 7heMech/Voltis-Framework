import { AuthMailRequestError } from "@voltis/modules/Auth/Errors/AuthMailRequestError";
import type { UsersTable } from "@voltis/modules/Auth/Internal/UsersTable";
import { AuthMailProtocol } from "@voltis/modules/Auth/Mail/AuthMailProtocol";
import type { SendAuthMailRequest } from "@voltis/modules/Auth/Types/SendAuthMailRequest";

/**
 * Reads what a queued auth email's job was handed. A queue's rows are
 * kept outside the process, so the payload is judged as untrusted: the
 * kind must be one of auth's emails and the user id one the users
 * table's key can hold, and what is acted on is rebuilt from those two
 * fields, so nothing else in the row reaches the sender.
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

        const kind: unknown = Object.hasOwn(payload, "kind") ? Reflect.get(payload, "kind") : undefined;
        const userId: unknown = Object.hasOwn(payload, "userId") ? Reflect.get(payload, "userId") : undefined;

        if (AuthMailProtocol.isMailKind(kind) === false)
        {
            throw new AuthMailRequestError("kind", "names no auth email.");
        }

        if (usersTable.isReadableId(userId) === false)
        {
            throw new AuthMailRequestError("userId", "is not an id the users table's key can hold.");
        }

        return { kind: kind, userId: userId };
    }
}
