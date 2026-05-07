import { describe, expect, test } from "bun:test";
import type { Application } from "@voltis/modules/System/Application";
import { ConsoleKernelDefinition } from "@voltis/modules/Console/ConsoleKernelDefinition";
import { KernelDefinition } from "@voltis/modules/System/KernelDefinition";

class StubConsoleKernel extends ConsoleKernelDefinition
{
    // Minimal concrete subclass — exists only to instantiate the abstract.
}

/**
 * `ConsoleKernelDefinition` is a placeholder until the Console runtime module
 * is fully built. Tests lock in the placeholder shape so a future
 * implementation does not silently break the bootstrap structure already in
 * use by every userland app.
 */
describe("ConsoleKernelDefinition (placeholder)", () => {
    describe("inheritance", () => {
        test("a concrete subclass is an instance of ConsoleKernelDefinition", () => {
            const kernel = new StubConsoleKernel();

            expect(kernel).toBeInstanceOf(ConsoleKernelDefinition);
        });

        test("ConsoleKernelDefinition extends the channel-agnostic KernelDefinition", () => {
            const kernel = new StubConsoleKernel();

            expect(kernel).toBeInstanceOf(KernelDefinition);
        });
    });

    describe("register() — placeholder no-op", () => {
        test("does not throw when called with a stub Application", () => {
            const kernel = new StubConsoleKernel();
            const fakeApplication = {} as Application;

            expect(() => kernel.register(fakeApplication)).not.toThrow();
        });

        test("repeated register() invocations remain safe (no internal state mutation)", () => {
            const kernel = new StubConsoleKernel();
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
            const kernel = new StubConsoleKernel();

            await Promise.resolve(kernel.boot());

            // No observable change — placeholder boot() is a no-op.
            expect(kernel).toBeInstanceOf(ConsoleKernelDefinition);
        });
    });
});
