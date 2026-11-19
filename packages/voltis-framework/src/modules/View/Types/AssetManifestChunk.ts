/**
 * One chunk of a front-end build, as the build's manifest describes it
 * and as far as the server reads it: the file to load, the stylesheets
 * that go with it, and the chunks it imports.
 */
export type AssetManifestChunk = {
    
    /** The built file, as a path from the build folder, such as `assets/main-4f2a9c.js`. */
    readonly file: string;

    /** Whether the chunk is an entry, which a page can load by name. */
    readonly isEntry: boolean;

    /** The stylesheets the chunk needs, each a path from the build folder. */
    readonly stylesheets: readonly string[];

    /** The manifest keys of the chunks this one imports as it loads. */
    readonly imports: readonly string[];
};
