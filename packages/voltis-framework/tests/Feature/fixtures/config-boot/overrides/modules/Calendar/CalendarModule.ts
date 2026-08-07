// Composed over `minimal-app` as `modules/Calendar/CalendarModule.ts`.
import type { ConfigModuleContribution } from "@voltis/modules/Config/Types/ConfigModuleContribution";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { Module } from "@voltis/modules/System/ModuleRegistry/Module";

// Contributes the `calendar` namespace the config-boot suite asserts AFTER
// boot, through the public config() surface — the observable signal that a
// userland module was discovered and its config() hook merged, over a real
// Application.boot(). Deliberately carries no recording statics and no
// register()-time reads: the merge-BEFORE-REGISTER ordering property is
// pinned by the committed `application-boot-register-visibility` fixture,
// whose module the test imports directly (which is why that one cannot be
// composed).
export class CalendarModule extends Module
{
    public override config(): ConfigModuleContribution
    {
        return {
            calendar: { defaultView: "week", limit: 25 },
        };
    }

    public register(container: ServiceContainer): void
    {
        void container;
    }
}
