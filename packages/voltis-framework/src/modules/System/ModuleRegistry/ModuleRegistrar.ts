import type { ConfigRepository } from "@voltis/modules/Config/ConfigRepository";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { ListenerRegistrationError } from "@voltis/modules/Events/Errors/ListenerRegistrationError";
import type { ListenerRegistrationWindow } from "@voltis/modules/Events/ListenerRegistrationWindow";
import { readConstructorName } from "@voltis/modules/ExceptionHandling/readConstructorName";
import { ScheduleDefinitionError } from "@voltis/modules/Queue/Errors/ScheduleDefinitionError";
import type { ScheduleRegistrationWindow } from "@voltis/modules/Queue/Scheduling/ScheduleRegistrationWindow";
import type { LoadedModule } from "@voltis/modules/System/ModuleRegistry/ModuleLoader";
import type { ModuleShutdownFailure } from "@voltis/modules/System/Shutdown/ShutdownReport";
import { MiddlewareGroupRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGroupRegistry";
import { MiddlewareAliasRegistry } from "@voltis/modules/Http/Middleware/MiddlewareAliasRegistry";
import { MiddlewareGroupRegistrar } from "@voltis/modules/Http/Middleware/MiddlewareGroupRegistrar";
import { MiddlewareAliasRegistrar } from "@voltis/modules/Http/Middleware/MiddlewareAliasRegistrar";

export class ModuleRegistrar
{
    private readonly loadedModules: readonly LoadedModule[];

    public constructor(loadedModules: readonly LoadedModule[])
    {
        this.loadedModules = loadedModules;
    }

    public collectConfigContributions(configRepository: ConfigRepository): void
    {
        for (const loadedModule of this.loadedModules)
        {
            const contribution = loadedModule.moduleInstance.config();

            if (contribution === null)
            {
                continue;
            }

            for (const [namespace, configValue] of Object.entries(contribution))
            {
                const source = `${loadedModule.sourceFilePath} (config() hook)`;
                configRepository.register(namespace, configValue, source);
            }
        }
    }

    public registerAll(container: ServiceContainer): void
    {
        for (const loadedModule of this.loadedModules)
        {
            loadedModule.moduleInstance.register(container);
        }
    }

    /**
     * Runs every module's `events()` hook, each with a registrar of its
     * own from `registrationWindow`, named by the module's source file
     * path in its refusals. A hook that returns a promise fails the
     * boot: registration is synchronous, and the window closes once
     * every hook has returned.
     */
    public registerEventListeners(registrationWindow: ListenerRegistrationWindow): void
    {
        for (const loadedModule of this.loadedModules)
        {
            const registrar = registrationWindow.registrarFor(loadedModule.sourceFilePath);
            const hookResult: unknown = loadedModule.moduleInstance.events(registrar);

            if (ModuleRegistrar.isThenable(hookResult))
            {
                throw new ListenerRegistrationError(
                    "async-events-hook",
                    loadedModule.sourceFilePath,
                    "its events() hook returned a promise. Registration closes once every module's hook has " +
                    "returned, so declare the hook without async and register synchronously."
                );
            }
        }
    }

    /**
     * Runs every module's `schedule()` hook, each with a schedule of its
     * own from `registrationWindow`, named by the module's source file
     * path in its refusals. A hook that returns a promise fails the boot:
     * registration is synchronous, and the window closes once every hook
     * has returned.
     */
    public registerSchedules(registrationWindow: ScheduleRegistrationWindow): void
    {
        for (const loadedModule of this.loadedModules)
        {
            const schedule = registrationWindow.scheduleFor(loadedModule.sourceFilePath);
            const hookResult: unknown = loadedModule.moduleInstance.schedule(schedule);

            if (ModuleRegistrar.isThenable(hookResult))
            {
                throw new ScheduleDefinitionError(
                    "async-schedule-hook",
                    loadedModule.sourceFilePath,
                    "its schedule() hook returned a promise. Registration closes once every module's hook has " +
                    "returned, so declare the hook without async and declare its entries synchronously."
                );
            }
        }
    }

    // Runs after container graph validation and before bootAll(). Each module gets a
    // fresh registrar instance pre-seeded with its own source file path so collision
    // errors can name both conflicting modules without the module knowing its own path.
    public registerMiddlewareGroups(
        groupRegistry: MiddlewareGroupRegistry,
        aliasRegistry: MiddlewareAliasRegistry
    ): void
    {
        for (const loadedModule of this.loadedModules)
        {
            const groupRegistrar = new MiddlewareGroupRegistrar(
                groupRegistry,
                aliasRegistry,
                loadedModule.sourceFilePath
            );

            const aliasRegistrar = new MiddlewareAliasRegistrar(
                aliasRegistry,
                groupRegistry,
                loadedModule.sourceFilePath
            );

            loadedModule.moduleInstance.middleware({ group: groupRegistrar, alias: aliasRegistrar });
        }
    }

    public async bootAll(container: ServiceContainer): Promise<void>
    {
        for (const loadedModule of this.loadedModules)
        {
            await loadedModule.moduleInstance.boot(container);
        }
    }

    /**
     * Run every module's `shutdown()` hook in REVERSE registration order —
     * dependents tear down before their dependencies, mirroring boot.
     * Continue-on-error: a throwing hook is collected (named by its class
     * plus source file path, which stays readable under minification) and
     * the remaining modules still tear down. `onModuleHook` fires before
     * each hook so the shutdown coordinator can name the one in flight if
     * the watchdog fires mid-pass.
     */
    public async shutdownAll(
        container: ServiceContainer,
        onModuleHook?: (moduleName: string) => void
    ): Promise<readonly ModuleShutdownFailure[]>
    {
        const failures: ModuleShutdownFailure[] = [];

        for (const loadedModule of [...this.loadedModules].reverse())
        {
            const moduleName =
                `${readConstructorName(loadedModule.moduleInstance.constructor)} (${loadedModule.sourceFilePath})`;

            onModuleHook?.(moduleName);

            try
            {
                await loadedModule.moduleInstance.shutdown(container);
            }
            catch (error)
            {
                failures.push({ moduleName: moduleName, error: error });
            }
        }

        return failures;
    }

    public moduleCount(): number
    {
        return this.loadedModules.length;
    }

    private static isThenable(value: unknown): boolean
    {
        return typeof value === "object" && value !== null && typeof Reflect.get(value, "then") === "function";
    }
}
