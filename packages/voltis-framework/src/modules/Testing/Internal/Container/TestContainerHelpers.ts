import { ClassNameIndexBuilder } from "@voltis/modules/Container/MapCompilation/ClassNameIndexBuilder";
import { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { ClassExportKind } from "@voltis/modules/Container/Types/ClassMetadata";
import type { ClassMetadata } from "@voltis/modules/Container/Types/ClassMetadata";
import type { DependencyMap, MutableDependencyMap } from "@voltis/modules/Container/Types/DependencyMap";
import type { ParameterMetadata } from "@voltis/modules/Container/Types/ParameterMetadata";

export function createTestServiceContainer(): ServiceContainer
{
    const emptyDependencyMap = new Map<string, ClassMetadata>();
    const emptyClassNameIndex = new Map<string, readonly string[]>();

    return new ServiceContainer({
        basePath: process.cwd(),
        dependencyMap: emptyDependencyMap,
        classNameIndex: emptyClassNameIndex,
    });
}

export type TestParameterMetadataOverrides = Partial<ParameterMetadata>;

export function createTestParameterMetadata(
    overrides: TestParameterMetadataOverrides = {}
): ParameterMetadata
{
    return {
        name: overrides.name ?? "value",
        declaredTypeName: overrides.declaredTypeName ?? null,
        dependencyKey: overrides.dependencyKey ?? null,
        isOptional: overrides.isOptional ?? false,
        isPrimitive: overrides.isPrimitive ?? false,
    };
}

export type TestClassMetadataOverrides = {
    readonly className: string;
    readonly classKey?: string;
    readonly filePath?: string;
    readonly exportKind?: ClassExportKind;
    readonly registryNamedExportIdentifier?: string;
    readonly constructorParameters?: readonly ParameterMetadata[];
    readonly methodParameters?: ReadonlyMap<string, readonly ParameterMetadata[]>;
};

export function createTestClassMetadata(overrides: TestClassMetadataOverrides): ClassMetadata
{
    const filePath = overrides.filePath ?? `modules/test/${overrides.className}.ts`;

    return {
        className: overrides.className,
        classKey: overrides.classKey ?? `${filePath}#${overrides.className}`,
        filePath: filePath,
        exportKind: overrides.exportKind ?? ClassExportKind.NAMED,
        registryNamedExportIdentifier:
            overrides.registryNamedExportIdentifier ?? overrides.className,
        constructorParameters: overrides.constructorParameters ?? [],
        methodParameters: overrides.methodParameters ?? new Map(),
    };
}

export type TestDependencyMapArtefacts = {
    readonly dependencyMap: DependencyMap;
    readonly classNameIndex: ReadonlyMap<string, readonly string[]>;
};

export function createTestDependencyMap(
    classMetadataEntries: readonly ClassMetadata[]
): TestDependencyMapArtefacts
{
    const mutableDependencyMap: MutableDependencyMap = new Map();

    for (const classMetadata of classMetadataEntries)
    {
        mutableDependencyMap.set(classMetadata.classKey, classMetadata);
    }

    const classNameIndexBuilder = new ClassNameIndexBuilder();

    return {
        dependencyMap: mutableDependencyMap,
        classNameIndex: classNameIndexBuilder.build(mutableDependencyMap),
    };
}

export type TestServiceContainerOptions = {
    readonly basePath?: string;
    readonly classMetadataEntries?: readonly ClassMetadata[];
};

export function createTestServiceContainerWith(options: TestServiceContainerOptions = {}): ServiceContainer
{
    const classMetadataEntries = options.classMetadataEntries ?? [];
    const artefacts = createTestDependencyMap(classMetadataEntries);

    return new ServiceContainer({
        basePath: options.basePath ?? process.cwd(),
        dependencyMap: artefacts.dependencyMap,
        classNameIndex: artefacts.classNameIndex,
    });
}
