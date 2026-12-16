import type { JobPayloadValue } from "#voltis/modules/Job/Types/JobPayloadValue";
import { CronCanonicalForm } from "#voltis/modules/Queue/Scheduling/Internal/CronCanonicalForm";
import type { ScheduleOccurrences } from "#voltis/modules/Queue/Scheduling/ScheduleOccurrences";
import type { QueueableWork } from "#voltis/modules/Queue/Types/QueueableWork";

/**
 * The stable key a schedule entry's record is kept under: a hash of what
 * makes the entry the one it is, which is its job, its payload, the
 * connection it queues on, when its expression comes due and its time zone.
 * Two workers work out the same key for the same entry, and an entry that
 * changes in any of them gets a new key, so it starts afresh. The expression
 * is hashed in its canonical form, so two that come due at the same times
 * however they are written, `0 9 * * 1` and `0 9 * * MON` say, make one key,
 * and rewriting an entry's expression without changing when it comes due
 * keeps its record.
 *
 * One of the framework's own entries carries the `voltis:` prefix, which
 * no application's entry can have, since theirs are bare hashes.
 */
export class ScheduleTaskKey
{
    public static readonly displayName: string = "ScheduleTaskKey";

    private static readonly FRAMEWORK_PREFIX: string = "voltis:";

    public static of(work: QueueableWork, occurrences: ScheduleOccurrences): string
    {
        const identity = JSON.stringify([
            work.kind,
            work.classKey,
            work.options.connection,
            CronCanonicalForm.of(occurrences.expression),
            occurrences.timeZone,
            ScheduleTaskKey.withSortedKeys(work.encodedPayload),
        ]);
        const hash = new Bun.CryptoHasher("sha256").update(identity).digest("hex");

        return work.kind === "framework" ? `${ScheduleTaskKey.FRAMEWORK_PREFIX}${hash}` : hash;
    }

    /**
     * The payload with every object's keys in one order, so two payloads
     * that hold the same data hash alike however they were written. Built
     * with `Object.fromEntries()`, which defines each key as data, so an own
     * `__proto__` key is kept and hashed rather than set as a prototype.
     */
    private static withSortedKeys(value: JobPayloadValue): JobPayloadValue
    {
        if (value === null || typeof value !== "object")
        {
            return value;
        }

        if (Array.isArray(value))
        {
            return (value as readonly JobPayloadValue[]).map((element) => ScheduleTaskKey.withSortedKeys(element));
        }

        const record = value as { readonly [key: string]: JobPayloadValue };
        const sortedEntries = Object.keys(record)
            .sort()
            .map((key): [string, JobPayloadValue] => [key, ScheduleTaskKey.withSortedKeys(record[key] as JobPayloadValue)]);

        return Object.fromEntries(sortedEntries);
    }
}
