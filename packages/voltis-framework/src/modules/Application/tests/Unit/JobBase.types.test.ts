import { describe, expect, test } from "bun:test";

import { Job } from "#voltis/modules/Application/Job";
import type { JobContext } from "#voltis/modules/Job/JobContext";
import type { Equal, Expect } from "#voltis/modules/Testing/Internal/TypeScript/Types/TypeEquality";

/**
 * How the `Job` base is typed for the class that extends it. `payload`
 * and `context` are protected: a job reads its own, and nothing outside
 * it can read or set them, which leaves the job invoker's structural cast
 * their one writer. `payload` takes the type the class declares, and
 * `null` when it declares none. `handle()` is abstract, so a job class
 * must declare it, with any parameters the container injects, and
 * returns nothing a caller could read. `failed()` is public, the hook
 * the runtime calls with whatever ended the job.
 *
 * The teeth are in `bun run typecheck`: the runtime test at the bottom
 * only proves the file loaded.
 */

type ReportPayload = { readonly reportId: string; readonly pages: number };

interface ReportRenderer
{
    render(reportId: string, signal: AbortSignal): Promise<void>;
}

class RenderReportJob extends Job<ReportPayload>
{
    public constructor(private readonly renderer: ReportRenderer)
    {
        super();
    }

    public async handle(): Promise<void>
    {
        const reportId: string = this.payload.reportId;
        const attempt: number = this.context.attempt;
        const signal: AbortSignal = this.context.signal;

        // @ts-expect-error — the payload is the type the class declares: pages is a number
        const pagesAsText: string = this.payload.pages;

        void attempt;
        void pagesAsText;

        await this.renderer.render(reportId, signal);
    }
}

class PruneReportsJob extends Job
{
    public handle(): void
    {
        const payload: null = this.payload;

        // @ts-expect-error — a job declaring no payload type has the payload null, so there is nothing to read off it
        const reportId: string = this.payload.reportId;

        void payload;
        void reportId;
    }
}

/** handle() takes what the container injects, the attempt's JobContext among it. */
class InjectedHandleJob extends Job<ReportPayload>
{
    public async handle(renderer: ReportRenderer, context: JobContext): Promise<void>
    {
        await renderer.render(this.payload.reportId, context.signal);
    }
}

function payloadAndContextOutside(job: RenderReportJob, context: JobContext): void
{
    // @ts-expect-error — payload is protected: only the job reads its own
    void job.payload;
    // @ts-expect-error — and nothing outside the job sets it
    job.payload = { reportId: "r-1", pages: 1 };
    // @ts-expect-error — context is protected too
    void job.context;
    // @ts-expect-error — and nothing outside the job sets it either
    job.context = context;
}

function handleIsAbstract(): readonly unknown[]
{
    // @ts-expect-error — the base is abstract: only a class declaring handle() runs
    const base = new Job();

    // @ts-expect-error — a job class that declares no handle() does not compile
    const missingHandle = class extends Job {};

    const returnsAValue = class extends Job
    {
        // @ts-expect-error — handle() returns nothing a caller could read: a job's outcome is its return or its throw
        public handle(): number
        {
            return 1;
        }
    };

    return [base, missingHandle, returnsAValue];
}

function failedShape(): void
{
    type _Failed = [
        Expect<Equal<Parameters<RenderReportJob["failed"]>[0], unknown>>,
        Expect<Equal<ReturnType<RenderReportJob["failed"]>, Promise<void>>>,
    ];

    const failedTyped: _Failed = [true, true];

    void failedTyped;

    // failed() is public: the runtime calls it on a job it built.
    void new PruneReportsJob().failed(new Error("the attempts are used up"));
}

describe("the Job base's typing", () => {
    test("every compile-time pin above is enforced by the type checker, not by this runtime pass", () => {
        // Bun erases types, so this case only proves the module loaded.
        // `bun run typecheck` is what enforces the pins.
        expect([
            typeof payloadAndContextOutside,
            typeof handleIsAbstract,
            typeof failedShape,
            typeof InjectedHandleJob,
        ]).toEqual(["function", "function", "function", "function"]);
    });
});
