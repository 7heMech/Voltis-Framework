// Composed over `minimal-app` as `modules/Config/ConfigModule.ts`.
import { config } from "@voltis/modules/Config/Helpers/config";
import type { ConfigModuleContribution } from "@voltis/modules/Config/Types/ConfigModuleContribution";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { Module } from "@voltis/modules/System/ModuleRegistry/Module";

// Userland-style module that ships its own config namespace AND records the
// values it sees during register() so the test can assert the config tree is
// fully merged by the time modules register.
export class ConfigModule extends Module
{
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
