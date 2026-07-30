import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { Module } from "@voltis/modules/System/ModuleRegistry/Module";
import { ShutdownHookLog } from "../../shared/Support/ShutdownHookLog";

/**
 * One of three interchangeable userland modules in the shutdown-lifecycle
 * fixture — see {@link AlphaModule} for what the trio is for. Three modules
 * (rather than two) let a test arm the failure on the module in the MIDDLE of
 * the teardown pass, which is what proves the pass continued past a throwing
 * hook rather than merely reaching the last one.
 */
export class BetaModule extends Module
{
    public static readonly moduleLabel: string = "BetaModule";

    public register(container: ServiceContainer): void
    {
        void container;

        ShutdownHookLog.record(`register:${BetaModule.moduleLabel}`);
    }

    public override shutdown(container: ServiceContainer): void
    {
        ShutdownHookLog.record(`shutdown:${BetaModule.moduleLabel}`);
        ShutdownHookLog.recordShutdownContainer(BetaModule.moduleLabel, container);

        const scheduledFailure = ShutdownHookLog.scheduledShutdownFailureFor(BetaModule.moduleLabel);

        if (scheduledFailure !== null)
        {
            throw scheduledFailure;
        }
    }
}
