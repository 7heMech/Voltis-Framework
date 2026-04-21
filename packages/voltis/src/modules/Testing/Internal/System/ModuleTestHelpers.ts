import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { Module } from "@voltis/modules/System/ModuleRegistry/Module";

export type TestModuleHook = (container: ServiceContainer) => void | Promise<void>;

export type TestModuleOptions = {
    readonly register?: TestModuleHook;
    readonly boot?: TestModuleHook;
};

/**
 * Create a programmatic Module subclass constructor for use in tests that need to
 * exercise the module registry without loading a real *Module.ts file from disk.
 */
export function createTestModuleSubclass(options: TestModuleOptions = {}): new () => Module
{
    const registerHook: TestModuleHook = options.register ?? (() => {});
    const bootHook: TestModuleHook = options.boot ?? (() => {});

    class TestModule extends Module
    {
        public register(container: ServiceContainer): void
        {
            void registerHook(container);
        }

        public override async boot(container: ServiceContainer): Promise<void>
        {
            await bootHook(container);
        }
    }

    return TestModule;
}
