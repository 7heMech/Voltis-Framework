import type { ConfigModuleContribution } from "@voltis/modules/Config/Types/ConfigModuleContribution";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { MiddlewareRegistrationContext } from "@voltis/modules/Http/Middleware/Types/MiddlewareRegistrationContext";
import { Module } from "@voltis/modules/System/ModuleRegistry/Module";

export type TestModuleHook = (container: ServiceContainer) => void | Promise<void>;

export type TestModuleConfigHook = () => ConfigModuleContribution | null;

export type TestModuleMiddlewareHook = (context: MiddlewareRegistrationContext) => void;

export type TestModuleOptions = {
    readonly config?: TestModuleConfigHook;
    readonly register?: TestModuleHook;
    readonly middleware?: TestModuleMiddlewareHook;
    readonly boot?: TestModuleHook;
};

/**
 * Create a programmatic Module subclass constructor for use in tests that need to
 * exercise the module registry without loading a real *Module.ts file from disk.
 */
export function createTestModuleSubclass(options: TestModuleOptions = {}): new () => Module
{
    const configHook = options.config;
    const registerHook: TestModuleHook = options.register ?? (() => {});
    const middlewareHook: TestModuleMiddlewareHook = options.middleware ?? (() => {});
    const bootHook: TestModuleHook = options.boot ?? (() => {});

    class TestModule extends Module
    {
        public override config(): ConfigModuleContribution | null
        {
            if (configHook === undefined)
            {
                return super.config();
            }

            return configHook();
        }

        public register(container: ServiceContainer): void
        {
            void registerHook(container);
        }

        public override middleware(context: MiddlewareRegistrationContext): void
        {
            middlewareHook(context);
        }

        public override async boot(container: ServiceContainer): Promise<void>
        {
            await bootHook(container);
        }
    }

    return TestModule;
}
