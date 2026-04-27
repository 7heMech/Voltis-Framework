import { config } from "@voltis/modules/Config/Helpers/config";
import type { ConfigModuleContribution } from "@voltis/modules/Config/Types/ConfigModuleContribution";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { Module } from "@voltis/modules/System/ModuleRegistry/Module";

// Duplicated from the application-boot fixture so the module's static state is
// exercised by exactly one test. Bun caches module files per path, and using a
// dedicated fixture keeps test env-var reads predictable even when the suite
// runs more than one boot in the same process.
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
