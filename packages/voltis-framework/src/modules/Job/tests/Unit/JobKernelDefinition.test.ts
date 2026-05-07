import { describe, expect, test } from "bun:test";
import type { Application } from "@voltis/modules/System/Application";
import { JobKernelDefinition } from "@voltis/modules/Job/JobKernelDefinition";
import { KernelDefinition } from "@voltis/modules/System/KernelDefinition";

class StubJobKernel extends JobKernelDefinition
{
    // Minimal concrete subclass — exists only to instantiate the abstract.
}

/**
 * `JobKernelDefinition` is a placeholder until the Job runtime module lands.
 * Tests lock in the placeholder shape so a future implementation does not
 * silently break the bootstrap structure already in use by every userland app.
 */
describe("JobKernelDefinition (placeholder)", () => {
    describe("inheritance", () => {
        test("a concrete subclass is an instance of JobKernelDefinition", () => {
            const kernel = new StubJobKernel();

            expect(kernel).toBeInstanceOf(JobKernelDefinition);
        });

        test("JobKernelDefinition extends the channel-agnostic KernelDefinition", () => {
            const kernel = new StubJobKernel();

            expect(kernel).toBeInstanceOf(KernelDefinition);
        });
    });

    describe("register() — placeholder no-op", () => {
        test("does not throw when called with a stub Application", () => {
            const kernel = new StubJobKernel();
            const fakeApplication = {} as Application;

            expect(() => kernel.register(fakeApplication)).not.toThrow();
        });

        test("repeated register() invocations remain safe (no internal state mutation)", () => {
            const kernel = new StubJobKernel();
            const fakeApplication = {} as Application;

            expect(() => {
                kernel.register(fakeApplication);
                kernel.register(fakeApplication);
                kernel.register(fakeApplication);
            }).not.toThrow();
        });
    });

    describe("boot() — inherited default", () => {
        test("default boot() resolves cleanly when not overridden", async () => {
            const kernel = new StubJobKernel();

            await Promise.resolve(kernel.boot());

            // No observable change — placeholder boot() is a no-op.
            expect(kernel).toBeInstanceOf(JobKernelDefinition);
        });
    });
});
