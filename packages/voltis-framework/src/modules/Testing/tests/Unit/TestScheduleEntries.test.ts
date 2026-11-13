import { describe, expect, test } from "bun:test";

import { Instant } from "@voltis/modules/DateTime/Instant";
import { TestScheduleEntries } from "@voltis/modules/Testing/Internal/Queue/TestScheduleEntries";

/**
 * The schedule entries the runner suites hand a `ScheduleRunner` by hand
 * must look like entries a module declares: a job's work, a task key of
 * their own, and occurrences read in the zone they name, so what a
 * suite proves about the runner holds for real entries.
 */
describe("TestScheduleEntries.reportEntry()", () =>
{
    test("queues the report job with its label as the payload, on the database connection's default queue, with no delay by default", () =>
    {
        const entry = TestScheduleEntries.reportEntry("nightly", "0 9 * * *");

        expect(entry.work).toMatchObject({
            kind: "job",
            classKey: TestScheduleEntries.JOB_KEY,
            className: "CompileReportJob",
            encodedPayload: { label: "nightly" },
            options: { connection: "database", queue: "default", delayMs: 0, maxAttempts: 3, timeoutMs: null },
        });
        expect(entry.declaredBy).toBe(TestScheduleEntries.DECLARED_BY);
    });

    test("entries that differ only by label get task keys of their own, so a runner keeps a record for each", () =>
    {
        const first = TestScheduleEntries.reportEntry("first", "0 9 * * *");
        const second = TestScheduleEntries.reportEntry("second", "0 9 * * *");

        expect(first.taskKey).not.toBe(second.taskKey);
        expect(TestScheduleEntries.reportEntry("first", "0 9 * * *").taskKey).toBe(first.taskKey);
    });

    test("reads its expression in the zone it names, and carries the delay it is given", () =>
    {
        const london = TestScheduleEntries.reportEntry("london", "0 9 * * *", "Europe/London", 2_500);
        const after = Instant.fromIso("2026-07-01T00:00:00.000Z");

        // 09:00 in London in July is 08:00 UTC, under British Summer Time.
        expect(london.occurrences.nextAfter(after)?.toEpochMilliseconds()).toBe(Instant.fromIso("2026-07-01T08:00:00.000Z").toEpochMilliseconds());
        expect(TestScheduleEntries.reportEntry("utc", "0 9 * * *").occurrences.nextAfter(after)?.toEpochMilliseconds())
            .toBe(Instant.fromIso("2026-07-01T09:00:00.000Z").toEpochMilliseconds());
        expect(london.work.options.delayMs).toBe(2_500);
    });
});
