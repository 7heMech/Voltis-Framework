import { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { ClassMetadata } from "@voltis/modules/Container/Types/ClassMetadata";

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
