import { describe, expect, test } from "bun:test";
import type { Application } from "@voltis/modules/System/Application";
import { KernelDefinition } from "@voltis/modules/System/KernelDefinition";

/**
 * Minimal subclass used to exercise the abstract contract. The base
 * `KernelDefinition` cannot be instantiated directly — every test goes
 * through this concrete shape.
 */
class StubKernelDefinition extends KernelDefinition
{
    public registerCallCount = 0;
    public lastRegisteredApplication: Application | null = null;

    public override register(application: Application): void
    {
        this.registerCallCount = this.registerCallCount + 1;
        this.lastRegisteredApplication = application;
    }
}

class StubKernelDefinitionWithCustomBoot extends StubKernelDefinition
{
    public bootCallCount = 0;
    public bootResolved = false;

    public override async boot(): Promise<void>
    {
        this.bootCallCount = this.bootCallCount + 1;
        await Promise.resolve();
        this.bootResolved = true;
    }
}

describe("KernelDefinition (channel-agnostic abstract base)", () => {
    describe("register() contract", () => {
        test("subclasses must implement register() — verified via the concrete stub running successfully", () => {
            const definition = new StubKernelDefinition();
            const fakeApplication = {} as Application;

            definition.register(fakeApplication);

            expect(definition.registerCallCount).toBe(1);
            expect(definition.lastRegisteredApplication).toBe(fakeApplication);
        });

        test("register() can be invoked multiple times without state corruption", () => {
            const definition = new StubKernelDefinition();
            const fakeApplication = {} as Application;

            definition.register(fakeApplication);
            definition.register(fakeApplication);
            definition.register(fakeApplication);

            expect(definition.registerCallCount).toBe(3);
        });
    });

    describe("boot() lifecycle hook", () => {
        test("default boot() is a no-op and resolves cleanly when not overridden", async () => {
            const definition = new StubKernelDefinition();

            const result = definition.boot();

            // Default returns void synchronously; awaiting still resolves.
            await Promise.resolve(result);

            // Nothing observable changes when the default no-op runs — the
            // assertion is that no error is thrown.
            expect(definition.registerCallCount).toBe(0);
        });

        test("subclasses can override boot() and the override runs to completion", async () => {
            const definition = new StubKernelDefinitionWithCustomBoot();

            await definition.boot();

            expect(definition.bootCallCount).toBe(1);
            expect(definition.bootResolved).toBe(true);
        });

        test("override-style boot() can return a Promise that the caller can await", async () => {
            const definition = new StubKernelDefinitionWithCustomBoot();

            const result = definition.boot();

            // Whether the implementation is sync or async, awaiting works.
            expect(result).toBeInstanceOf(Promise);
            await result;

            expect(definition.bootCallCount).toBe(1);
        });
    });

    describe("inheritance shape", () => {
        test("a stub subclass is an instance of KernelDefinition", () => {
            const definition = new StubKernelDefinition();

            expect(definition).toBeInstanceOf(KernelDefinition);
        });
    });
});
