import { config } from "@voltis/modules/Config/Helpers/config";
import type { ConfigModuleContribution } from "@voltis/modules/Config/Types/ConfigModuleContribution";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { Module } from "@voltis/modules/System/ModuleRegistry/Module";

// Records what register() observes so the suite can assert the config tree is
// fully merged (app-level values AND this module's own config() contribution)
// by the time modules register. The test reads the recording statics through
// its own import of this class, so this fixture must stay committed: the test
// and the booted app must load this file from the SAME path for the class to
// be one module instance.
export class ConfigModule extends Module
{
    // Declared without an initializer so TypeScript keeps the type as
    // `number | undefined` / `string | undefined` from the outer scope instead of
    // narrowing to the literal `undefined` type (which would break expect.toBe(...)
    // overloads in the integration test).
    public static recordedPortDuringRegister: number | undefined;
    public static recordedCalendarDuringRegister: string | undefined;

    public override config(): ConfigModuleContribution
    {
        return {
            calendar: { defaultView: "week", limit: 25 },
        };
    }

    public register(container: ServiceContainer): void
    {
        void container;
        ConfigModule.recordedPortDuringRegister = config<number>("app.port");
        ConfigModule.recordedCalendarDuringRegister = config<string>("calendar.defaultView");
    }
}
