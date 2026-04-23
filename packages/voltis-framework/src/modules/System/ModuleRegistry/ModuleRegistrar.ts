import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { LoadedModule } from "@voltis/modules/System/ModuleRegistry/ModuleLoader";

export class ModuleRegistrar
{
    private readonly loadedModules: readonly LoadedModule[];

    public constructor(loadedModules: readonly LoadedModule[])
    {
        this.loadedModules = loadedModules;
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
