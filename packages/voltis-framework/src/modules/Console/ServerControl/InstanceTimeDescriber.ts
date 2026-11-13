import { InstanceHeartbeat } from "@voltis/modules/Server/Instance/InstanceHeartbeat";

/**
 * Renders the timestamps a detached process records in its status file
 * for `server:status` and `queue:status`: how long ago, how long it has
 * run, how long until. A timestamp that does not parse renders as
 * unknown, since status files are user-writable.
 */
export class InstanceTimeDescriber
{
    public static readonly displayName: string = "InstanceTimeDescriber";

    /** `12s ago`, or how far in the future, marked, since that means the clock moved. */
    public static describeAge(timestampIso: string): string
    {
        const ageMs = InstanceHeartbeat.ageMsOf(timestampIso);

        if (ageMs === null)
        {
            return "unknown";
        }

        const ageSeconds = Math.round(ageMs / 1000);

        // A future timestamp renders honestly rather than clamping to a
        // reassuring "0s ago", and carries an inline marker because it is
        // never a normal display — even a small skew means the clock
        // moved since the write. Sub-second skew still rounds to zero.
        if (ageSeconds < 0)
        {
            return `${Math.abs(ageSeconds)}s in the future (Warning: clock moved)`;
        }

        return `${ageSeconds}s ago`;
    }

    /**
     * How long since `startedAtIso`, as `2h 14m`, or, for a start time in
     * the future, how far ahead it is, with the mark {@link describeAge}
     * gives a future heartbeat, since the clock moved after the start was
     * written. A sub-second skew rounds to zero, as it does there.
     */
    public static describeUptime(startedAtIso: string): string
    {
        const uptimeMs = InstanceHeartbeat.ageMsOf(startedAtIso);

        if (uptimeMs === null)
        {
            return "unknown";
        }

        const roundedSeconds = Math.round(uptimeMs / 1000);

        if (roundedSeconds < 0)
        {
            return `${InstanceTimeDescriber.describeWholeSeconds(-roundedSeconds)} in the future (Warning: clock moved)`;
        }

        return InstanceTimeDescriber.describeWholeSeconds(Math.max(0, Math.floor(uptimeMs / 1000)));
    }

    /** Whole elapsed units of `totalSeconds`, as `1d 2h 3m`, `2h 14m`, `3m 12s` or `42s`, never rounded up. */
    private static describeWholeSeconds(totalSeconds: number): string
    {
        const days = Math.floor(totalSeconds / 86_400);
        const hours = Math.floor((totalSeconds % 86_400) / 3_600);
        const minutes = Math.floor((totalSeconds % 3_600) / 60);
        const seconds = totalSeconds % 60;

        if (days > 0)
        {
            return `${days}d ${hours}h ${minutes}m`;
        }

        if (hours > 0)
        {
            return `${hours}h ${minutes}m`;
        }

        if (minutes > 0)
        {
            return `${minutes}m ${seconds}s`;
        }

        return `${seconds}s`;
    }

    /** `in 4s` for a time still to come, `now` once it has passed. */
    public static describeUntil(timestampIso: string): string
    {
        const ageMs = InstanceHeartbeat.ageMsOf(timestampIso);

        if (ageMs === null)
        {
            return "at an unknown time";
        }

        return ageMs >= 0 ? "now" : `in ${Math.ceil(-ageMs / 1000)}s`;
    }
}
