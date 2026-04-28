import type { CompiledClassRegistry } from "@voltis/modules/Container/Types/CompiledClassRegistry";
import { Module } from "@voltis/modules/System/ModuleRegistry/Module";
import type { DiscoveredModuleFile } from "@voltis/modules/System/ModuleRegistry/ModuleDiscoverer";

export type LoadedModule = {
    readonly sourceFilePath: string;
    readonly moduleInstance: Module;
};

export class ModuleLoader
{
    public async loadAll(
        discoveredModuleFiles: readonly DiscoveredModuleFile[],
        compiledClassRegistry?: CompiledClassRegistry | null
    ): Promise<readonly LoadedModule[]>
    {
        const loadedModules: LoadedModule[] = [];

        for (const discoveredModuleFile of discoveredModuleFiles)
        {
            loadedModules.push(await this.loadSingleModule(discoveredModuleFile, compiledClassRegistry ?? null));
        }

        return loadedModules;
    }

    private async loadSingleModule(
        discoveredModuleFile: DiscoveredModuleFile,
        compiledClassRegistry: CompiledClassRegistry | null
    ): Promise<LoadedModule>
    {
        const moduleClassExport = compiledClassRegistry === null
            ? await this.loadModuleClassFromDisk(discoveredModuleFile)
            : this.loadModuleClassFromRegistry(discoveredModuleFile, compiledClassRegistry);

        const moduleInstance = this.instantiateModule(moduleClassExport, discoveredModuleFile.relativePath);

        return {
            sourceFilePath: discoveredModuleFile.relativePath,
            moduleInstance: moduleInstance,
        };
    }

    private async loadModuleClassFromDisk(discoveredModuleFile: DiscoveredModuleFile): Promise<unknown>
    {
        const importedModule: Record<string, unknown> = await import(discoveredModuleFile.absolutePath);
        return this.findModuleClassExport(importedModule, discoveredModuleFile.relativePath);
    }

    private loadModuleClassFromRegistry(
        discoveredModuleFile: DiscoveredModuleFile,
        compiledClassRegistry: CompiledClassRegistry
    ): unknown
    {
        // The discovery layer derives `discoveredModuleFile` from the registry's own
        // moduleEntries in bundled mode, so a missing match here would indicate a
        // genuine integrity failure of the compiled artefact (someone hand-edited the
        // generated registry) rather than a routine miss. Fail loudly so the build is
        // re-run rather than letting boot proceed with a half-wired module set.
        const moduleEntry = compiledClassRegistry.moduleEntries.find(
            (candidateEntry) => candidateEntry.sourceFilePath === discoveredModuleFile.relativePath
        );

        if (moduleEntry === undefined)
        {
            throw new Error(
                `Compiled class registry has no module entry for '${discoveredModuleFile.relativePath}'. ` +
                `The registry was generated from a different application snapshot — re-run 'voltis compile' or 'voltis build'.`
            );
        }

        return moduleEntry.moduleConstructor;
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
