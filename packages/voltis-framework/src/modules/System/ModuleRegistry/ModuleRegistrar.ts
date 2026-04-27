import type { ConfigRepository } from "@voltis/modules/Config/ConfigRepository";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { LoadedModule } from "@voltis/modules/System/ModuleRegistry/ModuleLoader";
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

    public moduleCount(): number
    {
        return this.loadedModules.length;
    }
}
