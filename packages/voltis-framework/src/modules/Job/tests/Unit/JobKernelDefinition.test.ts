import { describe, expect, test } from "bun:test";

import { JobExceptionHandler } from "#voltis/modules/Job/ExceptionHandling/JobExceptionHandler";
import type { JobExceptionHandlerMapping } from "#voltis/modules/Job/ExceptionHandling/JobExceptionHandlerMapping";
import { JobKernelDefinition } from "#voltis/modules/Job/JobKernelDefinition";
import type { Application } from "#voltis/modules/System/Application";
import { KernelDefinition } from "#voltis/modules/System/KernelDefinition";

class StubJobKernel extends JobKernelDefinition
{
    // Declares nothing: leaving every field at its default is a valid configuration.
}

class AuditJobExceptionHandler extends JobExceptionHandler {}

class AuditedFailure extends Error {}

const AUDIT_MAPPING: JobExceptionHandlerMapping = {
    exceptions: [AuditedFailure],
    handler: AuditJobExceptionHandler,
};

class AuditingJobKernel extends JobKernelDefinition
{
    protected override readonly exceptionHandlers = [AUDIT_MAPPING];
}

/** An application that records what a kernel definition wires into it. */
function recordingApplication(): { readonly application: Application; readonly wired: JobExceptionHandlerMapping[] }
{
    const wired: JobExceptionHandlerMapping[] = [];
    const application = {
        jobExceptionHandlers: function(...mappings: JobExceptionHandlerMapping[]): void
        {
            wired.push(...mappings);
        },
    } as unknown as Application;

    return { application: application, wired: wired };
}

/**
 * `JobKernelDefinition` is what every userland `bootstrap/JobKernel.ts`
 * extends, so its shape is the bootstrap structure apps already depend on:
 * declaring fields, never reimplementing `register()`.
 */
describe("JobKernelDefinition", () => {
    describe("inheritance", () => {
        test("a concrete subclass is an instance of JobKernelDefinition", () => {
            expect(new StubJobKernel()).toBeInstanceOf(JobKernelDefinition);
        });

        test("JobKernelDefinition extends the channel-agnostic KernelDefinition", () => {
            expect(new StubJobKernel()).toBeInstanceOf(KernelDefinition);
        });
    });

    describe("register()", () => {
        test("a kernel declaring no handlers wires nothing, so an app can leave it empty", () => {
            const { application, wired } = recordingApplication();

            new StubJobKernel().register(application);

            expect(wired).toEqual([]);
        });

        test("declared exception handlers reach the application, which the job runtime reads them from", () => {
            const { application, wired } = recordingApplication();

            new AuditingJobKernel().register(application);

            expect(wired).toEqual([AUDIT_MAPPING]);
        });
    });

    describe("boot()", () => {
        test("the inherited default resolves cleanly when not overridden", async () => {
            const kernel = new StubJobKernel();

            await kernel.boot();

            expect(kernel).toBeInstanceOf(JobKernelDefinition);
        });
    });
});
