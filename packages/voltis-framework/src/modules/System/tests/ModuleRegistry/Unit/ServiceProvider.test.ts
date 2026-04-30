import { describe, expect, test } from "bun:test";
import { Module } from "@voltis/modules/System/ModuleRegistry/Module";
import { ServiceProvider } from "@voltis/modules/System/ModuleRegistry/ServiceProvider";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";

// ---------------------------------------------------------------------------
// Test fixtures
// ---------------------------------------------------------------------------

type CallRecord = { phase: "register" | "boot"; name: string; container: ServiceContainer };

function makeRecordingProvider(name: string, calls: CallRecord[]): new () => ServiceProvider
{
    class RecordingProvider extends ServiceProvider
    {
        public register(container: ServiceContainer): void
        {
            calls.push({ phase: "register", name, container });
        }

        public override boot(container: ServiceContainer): void
        {
            calls.push({ phase: "boot", name, container });
        }
    }

    return RecordingProvider;
}

function makeAsyncBootProvider(name: string, calls: CallRecord[], delayMs: number): new () => ServiceProvider
{
    class AsyncBootProvider extends ServiceProvider
    {
        public register(container: ServiceContainer): void
        {
            calls.push({ phase: "register", name, container });
        }

        public override async boot(container: ServiceContainer): Promise<void>
        {
            await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
            calls.push({ phase: "boot", name, container });
        }
    }

    return AsyncBootProvider;
}

function makeTestModule(
    registerCallback: (container: ServiceContainer) => void,
    bootCallback?: (container: ServiceContainer) => Promise<void>
): Module
{
    class TestModule extends Module
    {
        public register(container: ServiceContainer): void
        {
            registerCallback(container);
        }

        public override async boot(container: ServiceContainer): Promise<void>
        {
            if (bootCallback !== undefined)
            {
                await bootCallback(container);
            }
        }
    }

    return new TestModule();
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("ServiceProvider", () => {
    describe("single provider", () => {
        test("register() is called during registerServiceProviders phase, boot() during bootServiceProviders phase", async () => {
            const calls: CallRecord[] = [];
            const ProviderAlpha = makeRecordingProvider("alpha", calls);
            const container = createTestServiceContainer();

            const module = makeTestModule(
                (c) => { (module as unknown as { registerServiceProviders: Function }).registerServiceProviders(c, [ProviderAlpha]); },
                async (c) => { await (module as unknown as { bootServiceProviders: Function }).bootServiceProviders(c); }
            );

            module.register(container);
            expect(calls.map((r) => r.phase)).toEqual(["register"]);

            await module.boot(container);
            expect(calls.map((r) => r.phase)).toEqual(["register", "boot"]);
        });
    });

    describe("multiple providers", () => {
        test("register() and boot() are called in declaration order across both phases", async () => {
            const calls: CallRecord[] = [];
            const ProviderAlpha = makeRecordingProvider("alpha", calls);
            const ProviderBeta = makeRecordingProvider("beta", calls);
            const container = createTestServiceContainer();

            const module = makeTestModule(
                (c) => { (module as unknown as { registerServiceProviders: Function }).registerServiceProviders(c, [ProviderAlpha, ProviderBeta]); },
                async (c) => { await (module as unknown as { bootServiceProviders: Function }).bootServiceProviders(c); }
            );

            module.register(container);
            await module.boot(container);

            expect(calls.map((r) => r.name + "-" + r.phase)).toEqual([
                "alpha-register",
                "beta-register",
                "alpha-boot",
                "beta-boot",
            ]);
        });
    });

    describe("async boot", () => {
        test("async boot() on one provider is awaited before the next provider boots", async () => {
            const calls: CallRecord[] = [];
            const ProviderAlpha = makeAsyncBootProvider("alpha", calls, 10);
            const ProviderBeta = makeRecordingProvider("beta", calls);
            const container = createTestServiceContainer();

            const module = makeTestModule(
                (c) => { (module as unknown as { registerServiceProviders: Function }).registerServiceProviders(c, [ProviderAlpha, ProviderBeta]); },
                async (c) => { await (module as unknown as { bootServiceProviders: Function }).bootServiceProviders(c); }
            );

            module.register(container);
            await module.boot(container);

            expect(calls.map((r) => r.name + "-" + r.phase)).toEqual([
                "alpha-register",
                "beta-register",
                "alpha-boot",
                "beta-boot",
            ]);
        });
    });

    describe("class reference vs pre-built instance", () => {
        test("class reference is instantiated by the helper and its register/boot are called", async () => {
            const calls: CallRecord[] = [];
            const ProviderAlpha = makeRecordingProvider("alpha", calls);
            const container = createTestServiceContainer();

            const module = makeTestModule(
                (c) => { (module as unknown as { registerServiceProviders: Function }).registerServiceProviders(c, [ProviderAlpha]); },
                async (c) => { await (module as unknown as { bootServiceProviders: Function }).bootServiceProviders(c); }
            );

            module.register(container);
            await module.boot(container);

            expect(calls.map((r) => r.phase)).toEqual(["register", "boot"]);
        });

        test("pre-built instance is used directly and its register/boot are called", async () => {
            const calls: CallRecord[] = [];
            const ProviderAlpha = makeRecordingProvider("alpha", calls);
            const instance = new ProviderAlpha();
            const container = createTestServiceContainer();

            const module = makeTestModule(
                (c) => { (module as unknown as { registerServiceProviders: Function }).registerServiceProviders(c, [instance]); },
                async (c) => { await (module as unknown as { bootServiceProviders: Function }).bootServiceProviders(c); }
            );

            module.register(container);
            await module.boot(container);

            expect(calls.map((r) => r.phase)).toEqual(["register", "boot"]);
        });
    });

    describe("container identity", () => {
        test("the same ServiceContainer instance is passed to register() and boot() on every provider", async () => {
            const calls: CallRecord[] = [];
            const ProviderAlpha = makeRecordingProvider("alpha", calls);
            const ProviderBeta = makeRecordingProvider("beta", calls);
            const container = createTestServiceContainer();

            const module = makeTestModule(
                (c) => { (module as unknown as { registerServiceProviders: Function }).registerServiceProviders(c, [ProviderAlpha, ProviderBeta]); },
                async (c) => { await (module as unknown as { bootServiceProviders: Function }).bootServiceProviders(c); }
            );

            module.register(container);
            await module.boot(container);

            for (const call of calls)
            {
                expect(call.container).toBe(container);
            }
        });
    });

    describe("guards", () => {
        test("registerServiceProviders() called twice throws with a clear message", () => {
            const calls: CallRecord[] = [];
            const ProviderAlpha = makeRecordingProvider("alpha", calls);
            const container = createTestServiceContainer();

            const module = makeTestModule(
                (c) =>
                {
                    const helpers = module as unknown as { registerServiceProviders: Function };
                    helpers.registerServiceProviders(c, [ProviderAlpha]);
                    helpers.registerServiceProviders(c, [ProviderAlpha]);
                }
            );

            expect(() => module.register(container)).toThrow("registerServiceProviders() was already called");
        });

        test("bootServiceProviders() called twice throws with a clear message", async () => {
            const calls: CallRecord[] = [];
            const ProviderAlpha = makeRecordingProvider("alpha", calls);
            const container = createTestServiceContainer();

            const module = makeTestModule(
                (c) => { (module as unknown as { registerServiceProviders: Function }).registerServiceProviders(c, [ProviderAlpha]); },
                async (c) =>
                {
                    const helpers = module as unknown as { bootServiceProviders: Function };
                    await helpers.bootServiceProviders(c);
                    await helpers.bootServiceProviders(c);
                }
            );

            module.register(container);
            await expect(module.boot(container)).rejects.toThrow("bootServiceProviders() was already called");
        });

        test("bootServiceProviders() called without registerServiceProviders() is a no-op", async () => {
            const container = createTestServiceContainer();

            const module = makeTestModule(
                (_c) => {},
                async (c) => { await (module as unknown as { bootServiceProviders: Function }).bootServiceProviders(c); }
            );

            module.register(container);
            await expect(module.boot(container)).resolves.toBeUndefined();
        });
    });
});
