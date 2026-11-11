import { DependencyMapCompiler } from "@voltis/modules/Container/MapCompilation/DependencyMapCompiler";
import type { CompiledDependencyMapArtefacts } from "@voltis/modules/Container/MapCompilation/DependencyMapCompiler";
import { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { CompiledClassRegistry } from "@voltis/modules/Container/Types/CompiledClassRegistry";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";

/**
 * A committed userland tree scanned once by the real dependency map
 * compiler, from which a suite builds as many containers as it needs.
 * Scanning parses every file with the TypeScript compiler, so a suite
 * scans once, in `beforeAll()`, and builds a fresh container for each
 * case, which shares nothing with the last but the scan.
 *
 * The tree's classes are loaded by the container from their files, so a
 * suite that imports one of them from the same committed tree holds the
 * very class the container builds: the identity that resolution and a
 * class's static state depend on.
 */
export class ScannedFixtureTree
{
    public static readonly displayName: string = "ScannedFixtureTree";

    private constructor(
        private readonly rootPath: string,
        private readonly artefacts: CompiledDependencyMapArtefacts
    ) {}

    /** Scans the tree under `rootPath`, an absolute path, with no cache, so the scan always reads the files as they are. */
    public static async scan(rootPath: string): Promise<ScannedFixtureTree>
    {
        const artefacts = await new DependencyMapCompiler().compile({ basePath: rootPath, useCache: false });

        return new ScannedFixtureTree(rootPath, artefacts);
    }

    /**
     * A fresh container over the scan, as development runs it, finding a
     * class by its name; or, given `compiledClassRegistry`, as a
     * production build runs it, finding each class by its identity alone.
     */
    public createContainer(options: { readonly compiledClassRegistry?: CompiledClassRegistry } = {}): ServiceContainer
    {
        return new ServiceContainer({
            basePath: this.rootPath,
            dependencyMap: this.artefacts.dependencyMap,
            classNameIndex: this.artefacts.classNameIndex,
            ...(options.compiledClassRegistry === undefined ? {} : { compiledClassRegistry: options.compiledClassRegistry }),
        });
    }

    /**
     * The key the scan recorded for the class named `className`, which a
     * queued row would name it by. Fails loud when the scan recorded no
     * class of that name, or more than one.
     */
    public classKeyOf(className: string): string
    {
        const classKeys = this.artefacts.classNameIndex.get(className) ?? [];
        const [onlyClassKey] = classKeys;

        if (onlyClassKey === undefined || classKeys.length > 1)
        {
            throw new Error(
                `The scanned fixture tree holds ${classKeys.length} classes named '${className}', and a class key ` +
                "is asked for by a name exactly one class has."
            );
        }

        return onlyClassKey;
    }

    /**
     * The registry a production build installs, over the classes given,
     * each under the key the scan recorded for the name it is listed by.
     * A build registers every exported class, so a suite lists every
     * class a resolution reaches, its dependencies included. Listed by an
     * explicit name, since a class's own name is what a minifier changes.
     */
    public compiledClassRegistryFor(classesByName: ReadonlyMap<string, ServiceConstructor>): CompiledClassRegistry
    {
        const byClassKey = new Map<string, ServiceConstructor>();
        const byConstructor = new Map<ServiceConstructor, string>();

        for (const [className, constructor] of classesByName)
        {
            const classKey = this.classKeyOf(className);

            byClassKey.set(classKey, constructor);
            byConstructor.set(constructor, classKey);
        }

        return { byClassKey: byClassKey, byConstructor: byConstructor, moduleEntries: [] };
    }
}
