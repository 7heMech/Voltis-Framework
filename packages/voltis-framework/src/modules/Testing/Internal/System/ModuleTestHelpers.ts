import type { ConfigModuleContribution } from "@voltis/modules/Config/Types/ConfigModuleContribution";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { EventRegistrar } from "@voltis/modules/Events/EventRegistrar";
import type { MiddlewareRegistrationContext } from "@voltis/modules/Http/Middleware/Types/MiddlewareRegistrationContext";
import { Module } from "@voltis/modules/System/ModuleRegistry/Module";

export type TestModuleHook = (container: ServiceContainer) => void | Promise<void>;

export type TestModuleConfigHook = () => ConfigModuleContribution | null;

export type TestModuleMiddlewareHook = (context: MiddlewareRegistrationContext) => void;

/**
 * A module's `events()` hook. It may return anything, so a suite can
 * hand back a promise and see an async hook refused.
 */
export type TestModuleEventsHook = (events: EventRegistrar) => unknown;

export type TestModuleOptions = {
    readonly config?: TestModuleConfigHook;
    readonly register?: TestModuleHook;
    readonly middleware?: TestModuleMiddlewareHook;
    readonly events?: TestModuleEventsHook;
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
    const eventsHook: TestModuleEventsHook = options.events ?? (() => undefined);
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

        public override events(events: EventRegistrar): void
        {
            // What the hook returns is handed back as it is, a promise
            // included, as an async events() override would hand one back.
            return eventsHook(events) as undefined;
        }

        public override async boot(container: ServiceContainer): Promise<void>
        {
            await bootHook(container);
        }
    }

    return TestModule;
}
