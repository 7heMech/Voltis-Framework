/** What a watch on an application's source is started with. */
export type SourceWatchOptions = {
    readonly applicationRoot: string;

    /**
     * Hears every change under the watched folders and in the
     * application's root, as a path from the root with `/` between its
     * parts. A watched folder that was itself created, removed or
     * replaced is reported by its own name. Nothing is left out here:
     * the listener decides which changes matter.
     */
    readonly onChange: (relativePath: string) => void;

    /**
     * Hears that a folder can no longer be watched, with the folder as
     * a path from the root (`WatchedSourcePaths.ROOT_FOLDER`, `.`, for
     * the root itself) and what failed.
     */
    readonly onFailure: (watchedFolder: string, failure: unknown) => void;
};
