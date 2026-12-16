/**
 * What `PackageBuildRecord` writes beside a built package file: the
 * file's name in its folder, the full hash of the commit it was built
 * from, whether the package's files had uncommitted changes then, and
 * when it was built, as an ISO 8601 time in UTC.
 */
export type PackageBuildRecordContents = {
    readonly archiveFileName: string;
    readonly commit: string;
    readonly hadUncommittedChanges: boolean;
    readonly builtAt: string;
};
