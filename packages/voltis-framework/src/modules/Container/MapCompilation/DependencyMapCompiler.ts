import { CacheValidator } from "@voltis/modules/Container/Cache/CacheValidator";
import { ClassMetadataSerialiser } from "@voltis/modules/Container/Cache/ClassMetadataSerialiser";
import { DependencyMapCache } from "@voltis/modules/Container/Cache/DependencyMapCache";
import type { DependencyMapCacheFileEntry, SerialisedClassMetadata } from "@voltis/modules/Container/Cache/DependencyMapCacheEntry";
import { FileHashCalculator } from "@voltis/modules/Container/Cache/FileHashCalculator";
import { ClassDefinitionExtractor } from "@voltis/modules/Container/MapCompilation/ClassDefinitionExtractor";
import { ClassRegistryEmitter } from "@voltis/modules/Container/MapCompilation/ClassRegistryEmitter";
import { ConstructorParameterExtractor } from "@voltis/modules/Container/MapCompilation/ConstructorParameterExtractor";
import type { UnresolvedParameter } from "@voltis/modules/Container/MapCompilation/ConstructorParameterExtractor";
import { CanonicalTypeKeyResolver } from "@voltis/modules/Container/MapCompilation/CanonicalTypeKeyResolver";
import { DependencyMapBuilder } from "@voltis/modules/Container/MapCompilation/DependencyMapBuilder";
import { ImportResolutionMapBuilder } from "@voltis/modules/Container/MapCompilation/ImportResolutionMapBuilder";
import { ImportSpecifierResolver } from "@voltis/modules/Container/MapCompilation/ImportSpecifierResolver";
import type { PathAliasMapping } from "@voltis/modules/Container/MapCompilation/ImportSpecifierResolver";
import { MethodParameterExtractor } from "@voltis/modules/Container/MapCompilation/MethodParameterExtractor";
import { SourceFileDiscoverer } from "@voltis/modules/Container/MapCompilation/SourceFileDiscoverer";
import type { DiscoveredSourceFile } from "@voltis/modules/Container/MapCompilation/SourceFileDiscoverer";
import { SourceFileParser } from "@voltis/modules/Container/MapCompilation/SourceFileParser";
import type { ParsedSourceFile } from "@voltis/modules/Container/MapCompilation/SourceFileParser";
import { TypeReferenceNormaliser } from "@voltis/modules/Container/MapCompilation/TypeReferenceNormaliser";
import type { ClassMetadata } from "@voltis/modules/Container/Types/ClassMetadata";
import type { DependencyMap } from "@voltis/modules/Container/Types/DependencyMap";
import type { ParameterMetadata } from "@voltis/modules/Container/Types/ParameterMetadata";

export type DependencyMapCompilerOptions = {
    readonly basePath: string;
    readonly pathAliasMappings?: readonly PathAliasMapping[];
    readonly useCache?: boolean;
    /**
     * When true, `compile()` also writes the generated class registry TypeScript
     * file alongside `dependency-map.json`. Used by `voltis compile` and
     * `voltis build` so the resulting bundle can resolve classes by static
     * import rather than dynamic `import(path)`. Defaults to `false` so the
     * dev-time boot path stays a pure metadata compile.
     */
    readonly emitClassRegistry?: boolean;
};

const defaultInScopePrefixes: readonly string[] = ["modules", "shared"];

const defaultPathAliasMappings: readonly PathAliasMapping[] = [
    { aliasPrefix: "@modules/*", targetBaseRelativePath: "modules" },
    { aliasPrefix: "@shared/*", targetBaseRelativePath: "shared" },
    { aliasPrefix: "@app/*", targetBaseRelativePath: "." },
    { aliasPrefix: "@config/*", targetBaseRelativePath: "config" },
    { aliasPrefix: "@bootstrap/*", targetBaseRelativePath: "bootstrap" },
];

export type CompiledDependencyMapArtefacts = {
    readonly dependencyMap: DependencyMap;
    readonly classNameIndex: ReadonlyMap<string, readonly string[]>;
};

export class DependencyMapCompiler
{
    private readonly sourceFileDiscoverer: SourceFileDiscoverer;
    private readonly sourceFileParser: SourceFileParser;
    private readonly classDefinitionExtractor: ClassDefinitionExtractor;
    private readonly typeReferenceNormaliser: TypeReferenceNormaliser;
    private readonly constructorParameterExtractor: ConstructorParameterExtractor;
    private readonly methodParameterExtractor: MethodParameterExtractor;
    private readonly fileHashCalculator: FileHashCalculator;
    private readonly cacheValidator: CacheValidator;
    private readonly classMetadataSerialiser: ClassMetadataSerialiser;
    private readonly classRegistryEmitter: ClassRegistryEmitter;

    public constructor()
    {
        this.sourceFileDiscoverer = new SourceFileDiscoverer();
        this.sourceFileParser = new SourceFileParser();
        this.classDefinitionExtractor = new ClassDefinitionExtractor();
        this.typeReferenceNormaliser = new TypeReferenceNormaliser();
        this.constructorParameterExtractor = new ConstructorParameterExtractor(this.typeReferenceNormaliser);
        this.methodParameterExtractor = new MethodParameterExtractor(this.typeReferenceNormaliser);
        this.fileHashCalculator = new FileHashCalculator();
        this.cacheValidator = new CacheValidator();
        this.classMetadataSerialiser = new ClassMetadataSerialiser();
        this.classRegistryEmitter = new ClassRegistryEmitter();
    }

    public async compile(options: DependencyMapCompilerOptions): Promise<CompiledDependencyMapArtefacts>
    {
        const pathAliasMappings = options.pathAliasMappings ?? defaultPathAliasMappings;
        const importSpecifierResolver = new ImportSpecifierResolver(
            options.basePath,
            pathAliasMappings,
            defaultInScopePrefixes
        );
        const importResolutionMapBuilder = new ImportResolutionMapBuilder(importSpecifierResolver);

        const discoveredSourceFiles = await this.sourceFileDiscoverer.discover(options.basePath);
        const loadedSourceFiles = await this.loadSourceFiles(discoveredSourceFiles);
        const freshlyScannedFileHashes = this.computeFileHashes(loadedSourceFiles);
        const useCache = options.useCache ?? true;
        const emitClassRegistry = options.emitClassRegistry ?? false;

        // The cache fast-path skips AST parsing — but the registry emitter needs
        // the parsed AST to know which classes carry an `export` modifier.
        // Bypass the fast-path when emission is requested so we always have
        // fresh export data, then re-write the cache below for future boots.
        if (useCache && !emitClassRegistry)
        {
            const cachedArtefacts = await this.tryLoadFromCache(options.basePath, freshlyScannedFileHashes);

            if (cachedArtefacts !== null)
            {
                return cachedArtefacts;
            }
        }

        const parsedSourceFiles = this.parseSourceFiles(loadedSourceFiles);
        const importResolutionMap = importResolutionMapBuilder.build(parsedSourceFiles);
        const canonicalTypeKeyResolver = new CanonicalTypeKeyResolver(importResolutionMap);

        const dependencyMapBuilder = new DependencyMapBuilder();
        const perFileClassMetadata = new Map<string, ClassMetadata[]>();
        const exportedClassKeys = new Set<string>();

        for (const parsedSourceFile of parsedSourceFiles)
        {
            this.extractClassMetadataForFile(
                parsedSourceFile,
                canonicalTypeKeyResolver,
                dependencyMapBuilder,
                perFileClassMetadata,
                exportedClassKeys
            );
        }

        const dependencyMap = dependencyMapBuilder.build();

        if (useCache)
        {
            await this.writeCache(options.basePath, freshlyScannedFileHashes, perFileClassMetadata);
        }

        if (emitClassRegistry)
        {
            await this.classRegistryEmitter.emit({
                basePath: options.basePath,
                dependencyMap: dependencyMap,
                exportedClassKeys: exportedClassKeys,
            });
        }

        return {
            dependencyMap: dependencyMap,
            classNameIndex: this.buildClassNameIndex(dependencyMap),
        };
    }

    private async loadSourceFiles(
        discoveredSourceFiles: readonly DiscoveredSourceFile[]
    ): Promise<ReadonlyArray<{ discovered: DiscoveredSourceFile; sourceText: string }>>
    {
        const readPromises = discoveredSourceFiles.map(async (discoveredSourceFile) => ({
            discovered: discoveredSourceFile,
            sourceText: await Bun.file(discoveredSourceFile.absolutePath).text(),
        }));

        return Promise.all(readPromises);
    }

    private parseSourceFiles(
        loadedSourceFiles: ReadonlyArray<{ discovered: DiscoveredSourceFile; sourceText: string }>
    ): readonly ParsedSourceFile[]
    {
        return loadedSourceFiles.map((loadedSourceFile) =>
            this.sourceFileParser.parse(
                loadedSourceFile.discovered.absolutePath,
                loadedSourceFile.discovered.relativePath,
                loadedSourceFile.sourceText
            )
        );
    }

    private computeFileHashes(
        loadedSourceFiles: ReadonlyArray<{ discovered: DiscoveredSourceFile; sourceText: string }>
    ): ReadonlyMap<string, string>
    {
        const fileHashes = new Map<string, string>();

        for (const loadedSourceFile of loadedSourceFiles)
        {
            fileHashes.set(
                loadedSourceFile.discovered.relativePath,
                this.fileHashCalculator.calculateHash(loadedSourceFile.sourceText)
            );
        }

        return fileHashes;
    }

    private async tryLoadFromCache(
        basePath: string,
        freshlyScannedFileHashes: ReadonlyMap<string, string>
    ): Promise<CompiledDependencyMapArtefacts | null>
    {
        const dependencyMapCache = new DependencyMapCache(basePath);
        const cacheFile = await dependencyMapCache.read();

        if (cacheFile === null)
        {
            return null;
        }

        const cacheValidationOutcome = this.cacheValidator.validate(cacheFile, freshlyScannedFileHashes);

        // TODO (VOLT-115): Improve this gap, this is a performance bottleneck.
        if (cacheValidationOutcome.staleFilePaths.length > 0)
        {
            return null;
        }

        if (cacheValidationOutcome.validCachedEntries.length !== freshlyScannedFileHashes.size)
        {
            return null;
        }

        const dependencyMapBuilder = new DependencyMapBuilder();

        for (const cacheEntry of cacheValidationOutcome.validCachedEntries)
        {
            for (const serialisedClassMetadata of cacheEntry.classMetadata)
            {
                dependencyMapBuilder.addClassMetadata(this.classMetadataSerialiser.deserialise(serialisedClassMetadata));
            }
        }

        const dependencyMap = dependencyMapBuilder.build();

        return {
            dependencyMap: dependencyMap,
            classNameIndex: this.buildClassNameIndex(dependencyMap),
        };
    }

    private async writeCache(
        basePath: string,
        freshlyScannedFileHashes: ReadonlyMap<string, string>,
        perFileClassMetadata: ReadonlyMap<string, readonly ClassMetadata[]>
    ): Promise<void>
    {
        const cacheFileEntries: DependencyMapCacheFileEntry[] = [];

        for (const [fileRelativePath, fileHash] of freshlyScannedFileHashes)
        {
            const classMetadataList = perFileClassMetadata.get(fileRelativePath) ?? [];
            const serialisedClassMetadata: SerialisedClassMetadata[] = classMetadataList.map(
                (classMetadata) => this.classMetadataSerialiser.serialise(classMetadata)
            );

            cacheFileEntries.push({
                fileRelativePath: fileRelativePath,
                sha256Hash: fileHash,
                classMetadata: serialisedClassMetadata,
            });
        }

        const dependencyMapCache = new DependencyMapCache(basePath);
        await dependencyMapCache.write(cacheFileEntries);
    }

    private extractClassMetadataForFile(
        parsedSourceFile: ParsedSourceFile,
        canonicalTypeKeyResolver: CanonicalTypeKeyResolver,
        dependencyMapBuilder: DependencyMapBuilder,
        perFileClassMetadata: Map<string, ClassMetadata[]>,
        exportedClassKeys: Set<string>
    ): void
    {
        const extractedClassDefinitions = this.classDefinitionExtractor.extract(parsedSourceFile.sourceFile);
        const classMetadataForFile: ClassMetadata[] = [];

        for (const extractedClassDefinition of extractedClassDefinitions)
        {
            // Every declared class is indexed — including non-exported ones. Non-exported
            // classes are deliberately used by framework patterns such as `bindController`,
            // which declares a non-exported definition class (e.g. `class FooControllerDefinition`)
            // and exports only a bound-action proxy wrapping it. The container then resolves
            // the definition class via the direct constructor reference captured at
            // bindController() call time, not via a named export — so the class's metadata
            // must be in the map even though its identifier never crosses a module boundary.
            //
            // This has a trade-off: two files declaring a class with the same name (one
            // exported, one not — or two non-exported) produce a classNameIndex collision
            // and `DependencyResolver.findClassKeyForConstructor` will throw an "Ambiguous
            // class name" error when either is resolved by reference. That is the correct
            // behaviour — a clear rename is the only unambiguous remedy.
            const classKey = CanonicalTypeKeyResolver.buildLocalClassKey(
                parsedSourceFile.relativePath,
                extractedClassDefinition.className
            );

            const unresolvedConstructorParameters = this.constructorParameterExtractor.extract(
                extractedClassDefinition.classDeclaration
            );

            const unresolvedMethodParameterMap = this.methodParameterExtractor.extract(
                extractedClassDefinition.classDeclaration
            );

            const constructorParameters = this.resolveParameters(
                unresolvedConstructorParameters,
                parsedSourceFile.relativePath,
                canonicalTypeKeyResolver
            );

            const methodParameters = this.resolveMethodParameters(
                unresolvedMethodParameterMap,
                parsedSourceFile.relativePath,
                canonicalTypeKeyResolver
            );

            const classMetadata: ClassMetadata = {
                className: extractedClassDefinition.className,
                classKey: classKey,
                filePath: parsedSourceFile.relativePath,
                constructorParameters: constructorParameters,
                methodParameters: methodParameters,
            };

            dependencyMapBuilder.addClassMetadata(classMetadata);
            classMetadataForFile.push(classMetadata);

            if (extractedClassDefinition.isExported)
            {
                exportedClassKeys.add(classKey);
            }
        }

        // Only record files that contained at least one class — source files such as
        // route files, config files, or type-only files contain no class declarations
        // and do not need an entry in the per-file metadata map.
        if (classMetadataForFile.length > 0)
        {
            perFileClassMetadata.set(parsedSourceFile.relativePath, classMetadataForFile);
        }
    }

    private resolveParameters(
        unresolvedParameters: readonly UnresolvedParameter[],
        referencingFileRelativePath: string,
        canonicalTypeKeyResolver: CanonicalTypeKeyResolver
    ): ParameterMetadata[]
    {
        return unresolvedParameters.map((unresolvedParameter) => ({
            name: unresolvedParameter.name,
            declaredTypeName: unresolvedParameter.declaredTypeName,
            dependencyKey: unresolvedParameter.isPrimitive
                ? null
                : this.resolveDependencyKey(
                    referencingFileRelativePath,
                    unresolvedParameter.declaredTypeName,
                    canonicalTypeKeyResolver
                ),
            isOptional: unresolvedParameter.isOptional,
            isPrimitive: unresolvedParameter.isPrimitive,
        }));
    }

    private resolveMethodParameters(
        unresolvedMethodParameterMap: ReadonlyMap<string, readonly UnresolvedParameter[]>,
        referencingFileRelativePath: string,
        canonicalTypeKeyResolver: CanonicalTypeKeyResolver
    ): Map<string, readonly ParameterMetadata[]>
    {
        const methodParameterMap = new Map<string, readonly ParameterMetadata[]>();

        for (const [methodName, unresolvedParameters] of unresolvedMethodParameterMap)
        {
            methodParameterMap.set(
                methodName,
                this.resolveParameters(unresolvedParameters, referencingFileRelativePath, canonicalTypeKeyResolver)
            );
        }

        return methodParameterMap;
    }

    private resolveDependencyKey(
        referencingFileRelativePath: string,
        declaredTypeName: string | null,
        canonicalTypeKeyResolver: CanonicalTypeKeyResolver
    ): string | null
    {
        if (declaredTypeName === null)
        {
            return null;
        }

        return canonicalTypeKeyResolver.resolve(referencingFileRelativePath, declaredTypeName);
    }

    private buildClassNameIndex(dependencyMap: DependencyMap): ReadonlyMap<string, readonly string[]>
    {
        const classNameIndex = new Map<string, string[]>();

        for (const [classKey, classMetadata] of dependencyMap)
        {
            let entriesForName = classNameIndex.get(classMetadata.className);

            if (entriesForName === undefined)
            {
                entriesForName = [];
                classNameIndex.set(classMetadata.className, entriesForName);
            }

            entriesForName.push(classKey);
        }

        return classNameIndex;
    }
}
