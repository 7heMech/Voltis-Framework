import { describe, expect, test } from "bun:test";
import { Job } from "@voltis/modules/Application/Job";
import { FrameworkJobQueue } from "@voltis/modules/Queue/FrameworkJobs/FrameworkJobQueue";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { RecordingFrameworkJobQueue } from "@voltis/modules/Testing/Internal/Queue/RecordingFrameworkJobQueue";

/**
 * The framework job queue the Mail and Auth suites hand their module:
 * it records what each push was given, by which route, so a case pins
 * what a module queued without a queue to run it.
 */

class NotifyJob extends Job<{ readonly userId: number }>
{
    public static override readonly displayName: string = "NotifyJob";

    public async handle(): Promise<void>
    {
        // Never run: the queue only records the push.
    }
}

describe("RecordingFrameworkJobQueue", () =>
{
    test("records each push in order, with its route, its class, its name, its payload and its options", async () =>
    {
        const jobs = new RecordingFrameworkJobQueue();

        await jobs.queue.push(NotifyJob, { userId: 1 });
        await jobs.queue.pushToApplicationQueue(NotifyJob, { userId: 2 }, { queue: "mail" });

        expect(jobs.pushes).toEqual([
            { route: "framework-queue", jobName: "NotifyJob", jobClass: NotifyJob, payload: { userId: 1 }, options: null },
            { route: "application-queue", jobName: "NotifyJob", jobClass: NotifyJob, payload: { userId: 2 }, options: { queue: "mail" } },
        ]);
    });

    test("forgetPushes() empties the record, and a copy read before it keeps what it held", async () =>
    {
        const jobs = new RecordingFrameworkJobQueue();

        await jobs.queue.pushToApplicationQueue(NotifyJob, { userId: 1 });
        const before = jobs.pushes;
        jobs.forgetPushes();

        expect(before).toHaveLength(1);
        expect(jobs.pushes).toEqual([]);
    });

    test("schedules nothing: a module that schedules a job through it fails loud", () =>
    {
        expect(() => new RecordingFrameworkJobQueue().queue.schedule("a test")).toThrow("records pushes only, and schedules nothing");
    });

    test("registerOn() puts it on a container under the type the Queue module registers it under", async () =>
    {
        const jobs = new RecordingFrameworkJobQueue();
        const container = createTestServiceContainer();

        jobs.registerOn(container);

        expect(await container.resolve(FrameworkJobQueue)).toBe(jobs.queue);
    });
});
