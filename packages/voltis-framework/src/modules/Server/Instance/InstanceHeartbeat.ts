import { Clock } from "@voltis/modules/DateTime/Clock";
import { Instant } from "@voltis/modules/DateTime/Instant";

/**
 * Reads the heartbeat a detached process writes into its status file:
 * how old it is, and whether it is recent enough to prove the pid beside
 * it is still the process that wrote it. Status files are user-writable,
 * so a timestamp that does not parse proves nothing.
 */
export class InstanceHeartbeat
{
    public static readonly displayName: string = "InstanceHeartbeat";

    /**
     * Milliseconds since the timestamp, negative when it lies in the
     * future, or `null` when it does not parse.
     */
    public static ageMsOf(timestampIso: string): number | null
    {
        const parsedTimestamp = Instant.tryFromIso(timestampIso);

        if (parsedTimestamp.ok === false)
        {
            return null;
        }

        return Clock.now().toEpochMilliseconds() - parsedTimestamp.value.toEpochMilliseconds();
    }

    /**
     * Whether the heartbeat is within `freshnessWindowMs` of now, on either
     * side. A heartbeat from the future (the clock stepped back since the
     * write, or the file was edited) proves no more than a stale one, so a
     * one-sided check would let it vouch for a pid forever.
     */
    public static isFresh(heartbeatIso: string, freshnessWindowMs: number): boolean
    {
        const heartbeatAgeMs = InstanceHeartbeat.ageMsOf(heartbeatIso);

        return heartbeatAgeMs !== null && Math.abs(heartbeatAgeMs) <= freshnessWindowMs;
    }
}
