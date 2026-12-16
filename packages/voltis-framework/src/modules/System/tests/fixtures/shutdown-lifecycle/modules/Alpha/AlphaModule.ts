import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import { Module } from "#voltis/modules/System/ModuleRegistry/Module";
import { ShutdownHookLog } from "../../shared/Support/ShutdownHookLog";

/**
 * One of three interchangeable userland modules in the shutdown-lifecycle
 * fixture. Each records its own `register()` and `shutdown()` into the shared
 * {@link ShutdownHookLog}, so a test can compare the registration order the
 * framework actually used against the order the teardown pass ran them in.
 *
 * `moduleLabel` matches the class name deliberately: that is the name the
 * framework reports in a shutdown failure's step detail, so a test can arm a
 * failure by label and then assert on the detail it gets back.
 */
export class AlphaModule extends Module
{
    public static readonly moduleLabel: string = "AlphaModule";

    public register(container: ServiceContainer): void
    {
        void container;

        ShutdownHookLog.record(`register:${AlphaModule.moduleLabel}`);
    }

    public override shutdown(container: ServiceContainer): void
    {
        ShutdownHookLog.record(`shutdown:${AlphaModule.moduleLabel}`);
        ShutdownHookLog.recordShutdownContainer(AlphaModule.moduleLabel, container);

        const scheduledFailure = ShutdownHookLog.scheduledShutdownFailureFor(AlphaModule.moduleLabel);

        if (scheduledFailure !== null)
        {
            throw scheduledFailure;
        }
    }
}
