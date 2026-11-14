import { describe, expect, test } from "bun:test";

import { Job } from "@voltis/modules/Application/Job";
import { Listener } from "@voltis/modules/Application/Listener";
import { readConstructorName } from "@voltis/modules/ExceptionHandling/readConstructorName";
import { JobProtocol } from "@voltis/modules/Job/JobProtocol";
import type { JobContext } from "@voltis/modules/Job/JobContext";

/**
 * The `Job` base as a job class inherits it. The container builds a fresh
 * instance for each attempt and the job invoker then gives it the
 * attempt's payload and context, by a plain assignment to each field
 * through a structural cast. So the base assigns neither field itself and
 * hides neither behind an accessor, and each instance holds its own. Its
 * `failed()` hook does nothing unless a job overrides it, and every queue
 * option `config/queue.ts` also sets is declared without a value, so a
 * class that declares none leaves each to the call and to that file.
 *
 * The compile-time half — `payload` and `context` protected, `handle()`
 * abstract — is pinned in `JobBase.types.test.ts` beside this file.
 */

/**
 * The queue options a job class may declare that `config/queue.ts` also
 * sets, so a value on the base would replace the app's own setting for
 * every job that declares none.
 */
const CONFIGURED_OPTION_STATICS = [
    "queue",
    "connection",
    "maxAttempts",
    "timeout",
    "backoff",
    "delay",
    "onLeaseLost",
] as const;

type SummaryPayload = { readonly reportId: string };

type HandledAttempt = { readonly reportId: string; readonly attempt: number };

/** Records what its constructor and its handle() could read, so a case can say when each field was set. */
class SummariseReportJob extends Job<SummaryPayload>
{
    public readonly payloadDuringConstruction: unknown;
    public readonly contextDuringConstruction: unknown;
    public readonly handledAttempts: HandledAttempt[] = [];

    public constructor()
    {
        super();
        this.payloadDuringConstruction = this.payload;
        this.contextDuringConstruction = this.context;
    }

    public handle(): void
    {
        this.handledAttempts.push({ reportId: this.payload.reportId, attempt: this.context.attempt });
    }
}

/** A job that declares nothing of its own beyond handle(). */
class PruneReportsJob extends Job
{
    public handle(): void
    {
        // Nothing to prune here: the class exists for its inherited members.
    }
}

/**
 * An attempt's context as these cases need it: the base never reads its
 * context, and the job's handle() reads one property of it.
 */
function attemptContext(attempt: number): JobContext
{
    return { attempt } as unknown as JobContext;
}

/** The assignment the job invoker makes, through the same structural cast. */
function bindAsTheInvokerDoes(job: Job<unknown>, payload: unknown, context: JobContext): void
{
    const jobFields = job as unknown as { payload: unknown; context: JobContext };

    jobFields.payload = payload;
    jobFields.context = context;
}

describe("the Job base", () => {
    describe("payload and context", () => {
        test("neither is set while the job is constructed, nor after, until it is bound: the base assigns neither", () => {
            const job = new SummariseReportJob();

            expect(job.payloadDuringConstruction).toBeUndefined();
            expect(job.contextDuringConstruction).toBeUndefined();
            expect(Reflect.get(job, "payload")).toBeUndefined();
            expect(Reflect.get(job, "context")).toBeUndefined();
        });

        test("the base declares no accessor for either, so the invoker's plain assignment is what handle() reads", () => {
            const job = new SummariseReportJob();
            const payload = { reportId: "r-7" };
            const context = attemptContext(2);

            expect(Object.getOwnPropertyDescriptor(Job.prototype, "payload")).toBeUndefined();
            expect(Object.getOwnPropertyDescriptor(Job.prototype, "context")).toBeUndefined();

            bindAsTheInvokerDoes(job, payload, context);

            // Each lands as an ordinary field of the instance, holding the
            // very value bound, which handle() then reads.
            expect(Object.getOwnPropertyDescriptor(job, "payload")).toMatchObject({ value: payload, writable: true });
            expect(Object.getOwnPropertyDescriptor(job, "context")).toMatchObject({ value: context, writable: true });

            job.handle();

            expect(job.handledAttempts).toEqual([{ reportId: "r-7", attempt: 2 }]);
        });

        test("each instance holds its own: binding one attempt's instance leaves the next attempt's fresh instance unset", () => {
            const firstAttempt = new SummariseReportJob();

            bindAsTheInvokerDoes(firstAttempt, { reportId: "r-1" }, attemptContext(1));

            const secondAttempt = new SummariseReportJob();

            expect(Reflect.get(secondAttempt, "payload")).toBeUndefined();
            expect(Reflect.get(secondAttempt, "context")).toBeUndefined();
            expect(Reflect.get(firstAttempt, "payload")).toEqual({ reportId: "r-1" });
        });
    });

    describe("failed()", () => {
        test.each([
            ["an error", new Error("the report store was unreachable")],
            ["a thrown string", "unreachable"],
            ["undefined", undefined],
            ["null", null],
        ])("by default it resolves with nothing for %s, and leaves the job as it was", async (_label, failure) => {
            const job = new SummariseReportJob();

            bindAsTheInvokerDoes(job, { reportId: "r-3" }, attemptContext(3));

            const fieldsBefore = Object.entries(job);
            const outcome = job.failed(failure);

            expect(outcome).toBeInstanceOf(Promise);
            expect(await outcome).toBeUndefined();
            expect(Object.entries(job)).toEqual(fieldsBefore);
        });

        test("it is declared on the base, so a job that does not override it inherits the no-op", () => {
            expect(Object.hasOwn(Job.prototype, "failed")).toBe(true);
            expect(PruneReportsJob.prototype.failed).toBe(Job.prototype.failed);
        });
    });

    describe("what the base declares", () => {
        test("its own members are failed(), the five commit methods, dispatch() and queue(); handle() is left to the job class", () => {
            const memberNames = Object.getOwnPropertyNames(Job.prototype).filter((name) => name !== "constructor").sort();

            expect(memberNames).toEqual(["afterCommit", "clear", "commit", "discard", "dispatch", "failed", "queue", "transactional"]);

            for (const memberName of memberNames)
            {
                expect(typeof Reflect.get(Job.prototype, memberName)).toBe("function");
            }

            expect(Object.hasOwn(Job.prototype, "handle")).toBe(false);
        });

        test.each([...CONFIGURED_OPTION_STATICS])("%s is declared without a value, so a job class that sets none leaves it to the call and config/queue.ts", (optionName) => {
            // A timeout of null means no limit, so a base declaring null
            // would end every job's timeout; undefined leaves it to config.
            expect(Reflect.get(Job, optionName)).toBeUndefined();
            expect(Reflect.get(PruneReportsJob, optionName)).toBeUndefined();
        });

        test("the job brand is on the class, inherited by every subclass, and carried by no instance and no listener", () => {
            expect(JobProtocol.isJobClass(Job)).toBe(true);
            expect(JobProtocol.isJobClass(SummariseReportJob)).toBe(true);
            expect(Object.getOwnPropertySymbols(SummariseReportJob)).not.toContain(JobProtocol.JOB_BRAND);
            expect(JobProtocol.isJobClass(new SummariseReportJob())).toBe(false);
            expect(JobProtocol.isJobClass(Listener)).toBe(false);
            expect(JobProtocol.isJobClass(class PlainClass {})).toBe(false);
        });

        test("the base declares a displayName of its own, and a job class without one is named by its own class, never the base's", () => {
            expect(Object.hasOwn(Job, "displayName")).toBe(true);
            expect(Job.displayName).toBe("Job");
            expect(readConstructorName(SummariseReportJob)).toBe("SummariseReportJob");
        });
    });
});
