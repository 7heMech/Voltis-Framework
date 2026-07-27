import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { Module } from "@voltis/modules/System/ModuleRegistry/Module";
import { ShutdownHookLog } from "../../shared/Support/ShutdownHookLog";

/**
 * One of three interchangeable userland modules in the shutdown-lifecycle
 * fixture — see {@link AlphaModule} for what the trio is for.
 */
export class GammaModule extends Module
{
    public static readonly moduleLabel: string = "GammaModule";

    public register(container: ServiceContainer): void
    {
        void container;

        ShutdownHookLog.record(`register:${GammaModule.moduleLabel}`);
    }

    public override shutdown(container: ServiceContainer): void
    {
        ShutdownHookLog.record(`shutdown:${GammaModule.moduleLabel}`);
        ShutdownHookLog.recordShutdownContainer(GammaModule.moduleLabel, container);

        const scheduledFailure = ShutdownHookLog.scheduledShutdownFailureFor(GammaModule.moduleLabel);

        if (scheduledFailure !== null)
        {
            throw scheduledFailure;
        }
    }
}
