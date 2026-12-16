import type { DependencyMap } from "#voltis/modules/Container/Types/DependencyMap";

/**
 * Builds the `classNameIndex` map that groups canonical `classKey` values by
 * declared class name (`ClassMetadata.className`).
 *
 * Used wherever a `DependencyMap` is materialised — AST compilation, cache
 * rehydration, and bundled-artefact deserialisation — so name-based lookups
 * stay consistent across dev and production boot paths.
 */
export class ClassNameIndexBuilder
{
    public build(dependencyMap: DependencyMap): ReadonlyMap<string, readonly string[]>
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
