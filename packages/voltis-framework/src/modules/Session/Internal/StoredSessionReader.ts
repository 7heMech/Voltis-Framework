import { Clock } from "#voltis/modules/DateTime/Clock";
import { Duration } from "#voltis/modules/DateTime/Duration";
import type { Instant } from "#voltis/modules/DateTime/Instant";
import type { SessionDriverSource } from "#voltis/modules/Session/Internal/SessionDriverSource";
import { SessionFrameworkKeys } from "#voltis/modules/Session/Internal/SessionFrameworkKeys";
import { SessionIdentifiers } from "#voltis/modules/Session/Internal/SessionIdentifiers";
import { SessionValueCodec } from "#voltis/modules/Session/Payload/SessionValueCodec";
import type { SessionSettings } from "#voltis/modules/Session/SessionSettings";
import type { SessionUserId } from "#voltis/modules/Session/Types/SessionUserId";
import type { StoredFrameworkValue } from "#voltis/modules/Session/Types/StoredFrameworkValue";

/**
 * Reads stored sessions for another framework module, outside any
 * request: which of a set of sessions are still live, and what one of
 * them holds under a key the framework keeps for that module. The Auth
 * module asks both of an open stream's session, which makes no request
 * of its own to be judged by.
 *
 * - **Live is judged as a request's load judges it:** not past the
 *   absolute deadline, and used within `session.idleTimeout`.
 * - **No key of an application's is ever handed out.** Only a key
 *   `SessionFrameworkKeys` keeps for another module is read, and any
 *   other is refused.
 * - **An id that is not a session id names no session,** so it reaches
 *   no SQL and is answered as not live.
 * - **An id is matched whatever the case of its letters,** as the store
 *   compares a uuid, and each answer is keyed by the id as the caller
 *   gave it. The store answers with the id in lower case, the form the
 *   framework makes and stores, so each given id is looked up in its
 *   answer in that form.
 *
 * Framework modules resolve it from the container. It is not exported
 * from `voltis/session`.
 */
export class StoredSessionReader
{
    public static readonly displayName: string = "StoredSessionReader";

    public constructor(
        private readonly settings: SessionSettings,
        private readonly driverSource: SessionDriverSource
    ) {}

    /**
     * The sessions among `sessionIds` that are still live, each with the
     * user it belongs to, `null` for a guest's. A session that is not in
     * the answer has expired, was deleted, or holds a row that cannot be
     * read.
     */
    public async liveOwnersOf(sessionIds: readonly string[]): Promise<ReadonlyMap<string, SessionUserId | null>>
    {
        const readableIds = StoredSessionReader.sessionIdsAmong(sessionIds);

        if (readableIds.length === 0)
        {
            return new Map();
        }

        const now = Clock.now();
        const owners = await (await this.driverSource.driver()).findLiveOwnersByIds(readableIds, now, this.idleSince(now));
        const ownerByStoredId = new Map(owners.map((owner) => [owner.id, owner.userId]));

        return new Map(readableIds.flatMap((givenId): (readonly [string, SessionUserId | null])[] =>
        {
            const storedId = givenId.toLowerCase();

            return ownerByStoredId.has(storedId) ? [[givenId, ownerByStoredId.get(storedId) ?? null]] : [];
        }));
    }

    /**
     * What each session among `sessionIds` holds under `frameworkKey`,
     * as a named outcome for every id given: the value, decoded, or
     * that the session holds none, holds one that cannot be decoded, or
     * is not live. An id that is not a session id is answered as not
     * live.
     */
    public async frameworkValueOf(
        sessionIds: readonly string[],
        frameworkKey: string
    ): Promise<ReadonlyMap<string, StoredFrameworkValue>>
    {
        if (SessionFrameworkKeys.isKeptForAnotherModule(frameworkKey) === false)
        {
            throw new Error(
                `StoredSessionReader reads only a key SessionFrameworkKeys keeps for another framework module, and '${frameworkKey}' is not one.`
            );
        }

        const valuesBySessionId = new Map<string, StoredFrameworkValue>(
            sessionIds.map((sessionId) => [sessionId, { state: "not-live" }])
        );
        const readableIds = StoredSessionReader.sessionIdsAmong(sessionIds);

        if (readableIds.length === 0)
        {
            return valuesBySessionId;
        }

        const now = Clock.now();
        const records = await (await this.driverSource.driver()).findLiveByIds(readableIds, now, this.idleSince(now));
        const recordByStoredId = new Map(records.map((record) => [record.id, record]));

        for (const givenId of readableIds)
        {
            const record = recordByStoredId.get(givenId.toLowerCase());

            if (record !== undefined)
            {
                valuesBySessionId.set(givenId, StoredSessionReader.storedValueOf(record.values, frameworkKey));
            }
        }

        return valuesBySessionId;
    }

    private static storedValueOf(storedValues: Readonly<Record<string, unknown>>, frameworkKey: string): StoredFrameworkValue
    {
        if (Object.hasOwn(storedValues, frameworkKey) === false)
        {
            return { state: "none" };
        }

        const decoding = SessionValueCodec.decode(frameworkKey, storedValues[frameworkKey]);

        return decoding.outcome === "decoded" ? { state: "held", value: decoding.value } : { state: "unreadable" };
    }

    /** The earliest last activity that still counts as in use at `now`. */
    private idleSince(now: Instant): Instant
    {
        return now.minus(Duration.ofMilliseconds(this.settings.idleTimeoutMs));
    }

    private static sessionIdsAmong(candidates: readonly string[]): readonly string[]
    {
        return candidates.filter((candidate) => SessionIdentifiers.isSessionId(candidate));
    }
}
