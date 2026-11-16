import { RequestOwnedPlainDataRefusal } from "@voltis/modules/Database/Orm/UnitOfWork/RequestOwnedPlainDataRefusal";
import { TemporalPlainDataExtension } from "@voltis/modules/DateTime/PlainData/TemporalPlainDataExtension";
import { SessionValueError } from "@voltis/modules/Session/Errors/SessionValueError";
import type { SessionValue } from "@voltis/modules/Session/Types/SessionValue";
import type { SessionValueDecoding } from "@voltis/modules/Session/Types/SessionValueDecoding";
import { PlainDataError } from "@voltis/modules/Utilities/PlainDataCodec/Errors/PlainDataError";
import { PlainDataCodec } from "@voltis/modules/Utilities/PlainDataCodec/PlainDataCodec";
import type { PlainDataExtension } from "@voltis/modules/Utilities/PlainDataCodec/Types/PlainDataExtension";
import type { PlainDataValue } from "@voltis/modules/Utilities/PlainDataCodec/Types/PlainDataValue";

/**
 * The boundary a session's values cross: what a request stores, and what
 * a later request reads back. Each key's value crosses on its own.
 *
 * `encode()` allows plain data and temporal values, and refuses, with a
 * `SessionValueError` naming where and why, anything the store could not
 * hold or would change on the way back.
 *
 * `decode()` never throws: a stored value comes from outside the process,
 * so one that cannot be read is answered as an outcome, and the session
 * reads it as absent. What it hands back is frozen at every depth, so a
 * value read from a session cannot be changed in place without the
 * session knowing.
 */
export class SessionValueCodec
{
    public static readonly displayName: string = "SessionValueCodec";

    /**
     * The refusal goes first: nothing else may read an object the ORM
     * handed out, whose every other read could refuse.
     */
    private static readonly EXTENSIONS: readonly PlainDataExtension[] = [
        new RequestOwnedPlainDataRefusal(),
        new TemporalPlainDataExtension(),
    ];

    public static encode(storedKey: string, value: unknown): PlainDataValue
    {
        try
        {
            return PlainDataCodec.encode(value, { rootPath: storedKey, extensions: SessionValueCodec.EXTENSIONS });
        }
        catch (failure)
        {
            if (failure instanceof PlainDataError)
            {
                throw new SessionValueError(
                    storedKey,
                    failure.path,
                    failure.extensionReason ?? failure.reason,
                    failure.description,
                    failure.cause === undefined ? undefined : { cause: failure.cause }
                );
            }

            throw failure;
        }
    }

    public static decode(storedKey: string, storedValue: unknown): SessionValueDecoding
    {
        try
        {
            const decoded = PlainDataCodec.decode(storedValue, { rootPath: storedKey, extensions: SessionValueCodec.EXTENSIONS });

            // The codec hands back only what `encode()` allows in, which is
            // what `SessionValue` names.
            return { outcome: "decoded", value: SessionValueCodec.frozen(decoded) as SessionValue };
        }
        catch (failure)
        {
            if (failure instanceof PlainDataError)
            {
                return { outcome: "undecodable", reason: failure.extensionReason ?? failure.reason };
            }

            throw failure;
        }
    }

    /**
     * Freezes the arrays and plain objects the codec built, at every depth.
     * A temporal value is left as it is: it cannot be changed in place.
     */
    private static frozen(value: unknown): unknown
    {
        if (Array.isArray(value))
        {
            for (const element of value)
            {
                SessionValueCodec.frozen(element);
            }

            return Object.freeze(value);
        }

        if (typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype)
        {
            for (const propertyValue of Object.values(value))
            {
                SessionValueCodec.frozen(propertyValue);
            }

            return Object.freeze(value);
        }

        return value;
    }
}
