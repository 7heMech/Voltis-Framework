import type { ConfigModuleContribution } from "@voltis/modules/Config/Types/ConfigModuleContribution";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { EventRegistrar } from "@voltis/modules/Events/EventRegistrar";
import type { MiddlewareRegistrationContext } from "@voltis/modules/Http/Middleware/Types/MiddlewareRegistrationContext";
import type { Schedule } from "@voltis/modules/Queue/Scheduling/Schedule";
import { ServiceProvider } from "@voltis/modules/System/ModuleRegistry/ServiceProvider";

type ServiceProviderDefinition = ServiceProvider | (new () => ServiceProvider);

export abstract class Module
{
    private registeredProviders: ServiceProvider[] = [];
    private serviceProvidersRegistered = false;
    private providersBooted = false;

    public abstract register(container: ServiceContainer): void;

    public config(): ConfigModuleContribution | null
    {
        return null;
    }

    public middleware(context: MiddlewareRegistrationContext): void
    {
        void context;
    }

    /**
     * Wires this module's reactions to events, through `events`:
     * `listen()`, `subscribe()` and `publish()`. Runs once at boot,
     * after every module's `register()` and before any `boot()`, and
     * must not be async: registration closes once every module's hook
     * has returned, so the listeners never change while the
     * application runs. Default is a no-op.
     */
    public events(events: EventRegistrar): void
    {
        void events;
    }

    /**
     * Declares the jobs this module runs on a timetable, through
     * `schedule`: `schedule.job(SyncCalendarJob).everyFiveMinutes()`. Runs
     * once at boot, after every module's `events()` and before any
     * `boot()`, and must not be async: registration closes once every
     * module's hook has returned, so the schedule never changes while the
     * application runs. A queue worker runs what is declared here. Default
     * is a no-op.
     */
    public schedule(schedule: Schedule): void
    {
        void schedule;
    }

    public boot(container: ServiceContainer): void | Promise<void>
    {
        void container;
    }

    /**
     * Optional teardown that runs during graceful shutdown, in REVERSE
     * registration order (last booted, first shut down) — dependents tear
     * down before their dependencies. Runs after the HTTP listener has
     * stopped and in-flight requests have drained (a handler that ignored
     * its abort signal may still be running — the drain logs how many it
     * abandoned), and BEFORE framework
     * modules shut down, so framework services (and the logger) are still
     * fully usable here.
     *
     * Override to release resources this module owns: close connections,
     * stop background work, cancel timers, flush queues. Hooks are
     * continue-on-error — a throwing hook is logged and the remaining
     * modules still tear down. Default is a no-op.
     */
    public shutdown(container: ServiceContainer): void | Promise<void>
    {
        void container;
    }

    protected registerServiceProviders(
        container: ServiceContainer,
        definitions: ReadonlyArray<ServiceProviderDefinition>
    ): void
    {
        if (this.serviceProvidersRegistered)
        {
            throw new Error(
                `registerServiceProviders() was already called on this module instance. ` +
                `Call it exactly once inside register().`
            );
        }

        this.serviceProvidersRegistered = true;

        const instances = definitions.map(
            (definition) => definition instanceof ServiceProvider ? definition : new definition()
        );

        this.registeredProviders = instances;

        for (const provider of instances)
        {
            provider.register(container);
        }
    }

    protected async bootServiceProviders(container: ServiceContainer): Promise<void>
    {
        if (this.providersBooted)
        {
            throw new Error(
                `bootServiceProviders() was already called on this module instance. ` +
                `Call it exactly once inside boot().`
            );
        }

        this.providersBooted = true;

        for (const provider of this.registeredProviders)
        {
            await provider.boot(container);
        }
    }
}
