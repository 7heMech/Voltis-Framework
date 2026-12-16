import type { AssetManifestChunk } from "#voltis/modules/View/Types/AssetManifestChunk";

/**
 * One entry of a front-end build with everything it loads as it starts,
 * read from one reading of the manifest.
 */
export type ResolvedAssetEntry = {
    
    /** The entry's own chunk. */
    readonly entryChunk: AssetManifestChunk;

    /**
     * Every chunk the entry imports as it loads, directly or through
     * another chunk, each once, in the order the imports are followed.
     * A chunk loaded later by an `import()` call is not among them.
     */
    readonly importedChunks: readonly AssetManifestChunk[];
};
