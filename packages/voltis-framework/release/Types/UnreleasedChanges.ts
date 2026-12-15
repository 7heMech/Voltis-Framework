/** One commit, by its short hash and the first line of its message. */
export type ListedCommit = {
    readonly shortHash: string;
    readonly subject: string;
};

/**
 * What a package holds that no release has published, as of a branch or
 * commit (the ref). `released` names the newest tag of the package in the
 * ref's history, `<package>@<version>`, and the commits since it that
 * change a file the package ships. `never-released` means the ref's history
 * holds no tag of the package, and lists every commit that changed a file
 * it ships. Both give the version the package's `package.json` holds at
 * the ref, which a release raises before it is tagged. Commits are listed
 * newest first.
 */
export type UnreleasedChanges =
    | {
        readonly outcome: "released";
        readonly packageName: string;
        readonly versionAtRef: string;
        readonly latestTag: string;
        readonly commits: readonly ListedCommit[];
    }
    | {
        readonly outcome: "never-released";
        readonly packageName: string;
        readonly versionAtRef: string;
        readonly commits: readonly ListedCommit[];
    };
