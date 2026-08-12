import { GlobalServiceSlot } from "@voltis/modules/Container/GlobalSlots/GlobalServiceSlot";
import type { Application } from "@voltis/modules/System/Application";

/**
 * Global slot for the `Application` singleton behind the `app()`
 * helper — see {@link GlobalServiceSlot} for the cross-bundle
 * `Symbol.for` rationale every accessor shares. Bound by the
 * `Application` constructor itself, so `app()` is available from the
 * moment `new App({ basePath })` returns.
 */
const applicationSlot = new GlobalServiceSlot<Application>({
    slotKey: "voltis.framework.GlobalApplicationAccessor.slot",
    serviceLabel: "app()",
    bootHint:
        "was called before an Application was constructed. " +
        "Instantiate `new App({ basePath })` first.",
});

export function setGlobalApplication(application: Application): void
{
    applicationSlot.bind(application);
}

export function getGlobalApplication(): Application
{
    return applicationSlot.get();
}

export function resetGlobalApplication(): void
{
    applicationSlot.reset();
}
