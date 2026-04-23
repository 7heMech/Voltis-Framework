import type { ClassMetadata } from "@voltis/modules/Container/Types/ClassMetadata";
import type { MutableDependencyMap } from "@voltis/modules/Container/Types/DependencyMap";

export class DependencyMapBuilder
{
    private readonly dependencyMap: MutableDependencyMap;

    public constructor()
    {
        this.dependencyMap = new Map();
    }

    public addClassMetadata(classMetadata: ClassMetadata): void
    {
        if (this.dependencyMap.has(classMetadata.classKey))
        {
            throw new Error(
                `Duplicate class key detected during dependency map compilation: '${classMetadata.classKey}'. ` +
                `This indicates two classes compile to the same canonical key.`
            );
        }

        this.dependencyMap.set(classMetadata.classKey, classMetadata);
    }

    public build(): MutableDependencyMap
    {
        return this.dependencyMap;
    }
}
