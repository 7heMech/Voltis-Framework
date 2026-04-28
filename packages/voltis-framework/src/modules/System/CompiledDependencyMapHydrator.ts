import { ClassMetadataSerialiser } from "@voltis/modules/Container/Cache/ClassMetadataSerialiser";
import { DependencyMapBuilder } from "@voltis/modules/Container/MapCompilation/DependencyMapBuilder";
import { ClassNameIndexBuilder } from "@voltis/modules/Container/MapCompilation/ClassNameIndexBuilder";
import type { CompiledDependencyMapArtefacts } from "@voltis/modules/Container/MapCompilation/DependencyMapCompiler";
import type { CompiledArtefacts } from "@voltis/modules/System/CompiledArtefacts";

/**
 * Re-hydrates {@link CompiledDependencyMapArtefacts} from the embedded JSON
 * payload that `voltis build` installs via {@link setCompiledArtefacts}.
 *
 * In bundled production the framework cannot run the AST scan — source files
 * are not on disk — so this class uses the same {@link ClassMetadataSerialiser}
 * and {@link DependencyMapBuilder} as the on-disk cache loader, sourcing rows
 * from the inlined `dependencyMapPayload` instead of a file read. The
 * resulting map is shape-identical to what {@link DependencyMapCompiler} would
 * produce in dev.
 */
export class CompiledDependencyMapHydrator
{
    public hydrate(compiledArtefacts: CompiledArtefacts): CompiledDependencyMapArtefacts
    {
        const classMetadataSerialiser = new ClassMetadataSerialiser();
        const dependencyMapBuilder = new DependencyMapBuilder();

        for (const cacheFileEntry of compiledArtefacts.dependencyMapPayload.entries)
        {
            for (const serialisedClassMetadata of cacheFileEntry.classMetadata)
            {
                dependencyMapBuilder.addClassMetadata(
                    classMetadataSerialiser.deserialise(serialisedClassMetadata)
                );
            }
        }

        const dependencyMap = dependencyMapBuilder.build();
        const classNameIndexBuilder = new ClassNameIndexBuilder();

        return {
            dependencyMap: dependencyMap,
            classNameIndex: classNameIndexBuilder.build(dependencyMap),
        };
    }
}
