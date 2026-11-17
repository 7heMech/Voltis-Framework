import { RequestOwnedPlainDataRefusal } from "@voltis/modules/Database/Orm/UnitOfWork/RequestOwnedPlainDataRefusal";
import { TemporalPlainDataExtension } from "@voltis/modules/DateTime/PlainData/TemporalPlainDataExtension";
import { JobPayloadError } from "@voltis/modules/Job/Errors/JobPayloadError";
import { PlainDataError } from "@voltis/modules/Utilities/PlainDataCodec/Errors/PlainDataError";
import { PlainDataCodec } from "@voltis/modules/Utilities/PlainDataCodec/PlainDataCodec";
import type { JobPayloadRefusalReason } from "@voltis/modules/Job/Types/JobPayloadRefusalReason";
import type { JobPayloadValue } from "@voltis/modules/Job/Types/JobPayloadValue";
import type { QueuedWorkKind } from "@voltis/modules/Job/Types/QueuedWorkKind";
import type { PlainDataExtension } from "@voltis/modules/Utilities/PlainDataCodec/Types/PlainDataExtension";

/**
 * The boundary a job's data crosses: what a job is queued with, and what
 * it reads back on a worker, perhaps days later in another process.
 *
 * `encode()` allows plain data and temporal values, and refuses, naming
 * where and why, anything a queue could not store or would change on the
 * way back, with one harmless exception: `-0` comes back as `0`. It
 * refuses what the database would refuse or alter, such as a NUL
 * character or an own `__proto__` key, so a mistake shows under the sync
 * driver in development, never first in production.
 *
 * The result is a value rather than JSON text, because text bound to a
 * `jsonb` column is stored as a JSON string. A temporal value travels as
 * a tagged object, with an explicit precision, because `toJSON()` follows
 * the `datetime.iso.precision` setting.
 *
 * `decode()` takes parsed data, since a `jsonb` read arrives parsed, and
 * rebuilds the temporal values. It refuses an own `__proto__` key and a
 * `constructor.prototype` shape, as `encode()` does, since stored data
 * comes from outside the process, so the plain objects it builds can never
 * be given a prototype by the data.
 *
 * Every object `decode()` builds has its keys in sorted order, by code
 * unit, at every depth, so a job and a queued listener read their data in
 * one order whichever driver carried it: a `jsonb` column reorders keys,
 * shortest first, while the sync driver keeps them as written. Keys that
 * read as array indexes, such as `"2"` and `"10"`, still come first, in
 * numeric order, since a JavaScript object always orders them so.
 *
 * An event queued for a listener crosses the same boundary, through
 * `encodeOwnFields()` and `decodeFields()`, with its refusals naming the
 * event rather than a payload.
 */
export class JobPayloadCodec
{
    public static readonly displayName: string = "JobPayloadCodec";

    private static readonly PAYLOAD_ROOT_PATH: string = "payload";

    /**
     * The refusal goes first: nothing else may read an object the ORM
     * handed out, whose every other read could refuse.
     */
    private static readonly EXTENSIONS: readonly PlainDataExtension[] = [
        new RequestOwnedPlainDataRefusal(),
        new TemporalPlainDataExtension(),
    ];

    public static encode(payload: unknown): JobPayloadValue
    {
        return JobPayloadCodec.carrying("job", () => PlainDataCodec.encode(payload, {
            rootPath: JobPayloadCodec.PAYLOAD_ROOT_PATH,
            extensions: JobPayloadCodec.EXTENSIONS,
        }));
    }

    public static decode(value: unknown): unknown
    {
        return JobPayloadCodec.carrying("job", () => PlainDataCodec.decode(value, {
            rootPath: JobPayloadCodec.PAYLOAD_ROOT_PATH,
            extensions: JobPayloadCodec.EXTENSIONS,
        }));
    }

    /**
     * An event's own fields, encoded as a plain object would be, the
     * event's class aside: the rules a payload follows apply to each
     * field. `rootPath`, the event's name, starts every path a refusal
     * names, such as `UserRegisteredEvent.user`.
     */
    public static encodeOwnFields(event: object, rootPath: string): JobPayloadValue
    {
        return JobPayloadCodec.carrying("listener", () => PlainDataCodec.encodeOwnProperties(event, {
            rootPath: rootPath,
            extensions: JobPayloadCodec.EXTENSIONS,
        }));
    }

    /** An event's fields, decoded from what `encodeOwnFields()` gave. */
    public static decodeFields(value: unknown, rootPath: string): unknown
    {
        return JobPayloadCodec.carrying("listener", () => PlainDataCodec.decode(value, {
            rootPath: rootPath,
            extensions: JobPayloadCodec.EXTENSIONS,
        }));
    }

    /**
     * Runs one call to the plain-data codec, and turns its refusal into
     * this module's own, worded for what carried the value.
     */
    private static carrying<ResultType>(kind: QueuedWorkKind, work: () => ResultType): ResultType
    {
        try
        {
            return work();
        }
        catch (failure)
        {
            if (failure instanceof PlainDataError)
            {
                throw new JobPayloadError(
                    failure.path,
                    JobPayloadCodec.reasonOf(failure),
                    kind,
                    failure.cause === undefined ? undefined : { cause: failure.cause }
                );
            }

            throw failure;
        }
    }

    /**
     * The plain-data codec's reason in this module's vocabulary. The two
     * that differ: a refusal by an extension is the ORM's, the only
     * extension given here that refuses, and a tagged value that cannot be
     * read back is a temporal one, the only kind tagged here.
     */
    private static reasonOf(failure: PlainDataError): JobPayloadRefusalReason
    {
        switch (failure.reason)
        {
            case "extension":
                return "request-owned";
            case "malformed-tagged-value":
                return "malformed-temporal";
            default:
                return failure.reason;
        }
    }
}
