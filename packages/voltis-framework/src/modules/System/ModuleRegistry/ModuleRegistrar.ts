import type { ConfigRepository } from "@voltis/modules/Config/ConfigRepository";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { LoadedModule } from "@voltis/modules/System/ModuleRegistry/ModuleLoader";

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
