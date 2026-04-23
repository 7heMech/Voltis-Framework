import { Module } from "@voltis/modules/System/ModuleRegistry/Module";
import type { DiscoveredModuleFile } from "@voltis/modules/System/ModuleRegistry/ModuleDiscoverer";

export type LoadedModule = {
    readonly sourceFilePath: string;
    readonly moduleInstance: Module;
};

export class ModuleLoader
{
    public async loadAll(discoveredModuleFiles: readonly DiscoveredModuleFile[]): Promise<readonly LoadedModule[]>
    {
        const loadedModules: LoadedModule[] = [];

        for (const discoveredModuleFile of discoveredModuleFiles)
        {
            loadedModules.push(await this.loadSingleModule(discoveredModuleFile));
        }

        return loadedModules;
    }

    private async loadSingleModule(discoveredModuleFile: DiscoveredModuleFile): Promise<LoadedModule>
    {
        const importedModule: Record<string, unknown> = await import(discoveredModuleFile.absolutePath);
        const moduleClassExport = this.findModuleClassExport(importedModule, discoveredModuleFile.relativePath);
        const moduleInstance = this.instantiateModule(moduleClassExport, discoveredModuleFile.relativePath);

        return {
            sourceFilePath: discoveredModuleFile.relativePath,
            moduleInstance: moduleInstance,
        };
    }

    private findModuleClassExport(importedModule: Record<string, unknown>, sourceFilePath: string): unknown
    {
        for (const exportValue of Object.values(importedModule))
        {
            if (typeof exportValue !== "function")
            {
                continue;
            }

            if (this.inheritsFromModule(exportValue as new () => unknown))
            {
                return exportValue;
            }
        }

        throw new Error(
            `Module file '${sourceFilePath}' does not export a class that extends Module. ` +
            `Expected a single subclass of Module to be exported.`
        );
    }

    private inheritsFromModule(candidateConstructor: new () => unknown): boolean
    {
        // Arrow functions and other non-class callables do not have a `prototype` property.
        // Guard against this up front so `Object.getPrototypeOf(undefined)` never throws.
        const candidatePrototype = (candidateConstructor as { prototype?: unknown }).prototype;

        if (candidatePrototype === undefined || candidatePrototype === null)
        {
            return false;
        }

        let currentPrototype = Object.getPrototypeOf(candidatePrototype);

        while (currentPrototype !== null && currentPrototype !== undefined)
        {
            if (currentPrototype === Module.prototype)
            {
                return true;
            }

            currentPrototype = Object.getPrototypeOf(currentPrototype);
        }

        return false;
    }

    private instantiateModule(moduleClassExport: unknown, sourceFilePath: string): Module
    {
        if (typeof moduleClassExport !== "function")
        {
            throw new Error(`Module export in '${sourceFilePath}' is not a class.`);
        }

        const instance: unknown = new (moduleClassExport as new () => unknown)();

        if (!(instance instanceof Module))
        {
            throw new Error(`Module export in '${sourceFilePath}' did not produce an instance of Module.`);
        }

        return instance;
    }
}
