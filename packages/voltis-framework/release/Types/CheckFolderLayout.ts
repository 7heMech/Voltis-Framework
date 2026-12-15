/** Where each part of the installed-app check sits inside its temporary folder. */
export type CheckFolderLayout = {
    readonly workFolderPath: string;

    /** Copies of the two files the build wrote, at a path no earlier run used. */
    readonly voltisArchivePath: string;
    readonly createVoltisArchivePath: string;

    /** An empty package that `create-voltis` is installed into. */
    readonly installerPath: string;

    /** The app `create-voltis` makes. */
    readonly applicationRoot: string;
};
