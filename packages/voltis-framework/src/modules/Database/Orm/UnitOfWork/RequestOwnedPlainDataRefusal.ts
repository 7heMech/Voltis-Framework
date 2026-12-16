import { RequestOwnedObjectMarker } from "#voltis/modules/Database/Orm/UnitOfWork/RequestOwnedObjectMarker";
import type { PlainDataClaim } from "#voltis/modules/Utilities/PlainDataCodec/Types/PlainDataClaim";
import type { PlainDataExtension } from "#voltis/modules/Utilities/PlainDataCodec/Types/PlainDataExtension";
import type { PlainDataRestoration } from "#voltis/modules/Utilities/PlainDataCodec/Types/PlainDataRestoration";

/**
 * Keeps an object the ORM handed out from travelling through
 * `PlainDataCodec`: such an object belongs to the request that read it,
 * and must not be stored or carried into another.
 *
 * Given first among a codec's extensions, because nothing else may read
 * such an object: every other read of it could refuse.
 */
export class RequestOwnedPlainDataRefusal implements PlainDataExtension
{
    public static readonly displayName: string = "RequestOwnedPlainDataRefusal";

    /** The reason this extension's refusals carry. */
    public static readonly REASON: string = "request-owned";

    public claim(value: object): PlainDataClaim
    {
        // Held in a boolean because the marker's type guard would narrow
        // `value` away in the branch that answers `unclaimed`.
        const isRequestOwned: boolean = RequestOwnedObjectMarker.marks(value);

        if (isRequestOwned === false)
        {
            return { outcome: "unclaimed" };
        }

        return {
            outcome: "refused",
            reason: RequestOwnedPlainDataRefusal.REASON,
            description:
                "it is an object the ORM handed out, which belongs to the request that read it. " +
                "Carry its id and load it where the data is read, or carry a plain copy from copyOf().",
        };
    }

    public restore(_tag: string, _text: string): PlainDataRestoration
    {
        return { outcome: "unknown-tag" };
    }
}
