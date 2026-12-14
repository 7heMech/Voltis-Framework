import { VOLTIS_VERSION } from "#voltis/main";

/**
 * Where a complete copy of one of an application's config files is
 * found, written as the closing sentences of an error that says a
 * setting from that file is missing.
 *
 * Every framework module that reads a `config/*.ts` file refuses to
 * boot when the file, or a setting in it, is missing. Whoever reads
 * that error has an installed application, so the sentences name what
 * they can reach: the same file in any new app made with
 * `bun create voltis`, and the starter's copy in the Voltis repository.
 * Each error names its own file through this class, so the advice is
 * written once.
 *
 * The repository's copy is linked at the tag of the running framework's
 * release, `voltis@<version>`, so the file shown is the starter's as it
 * stood when that version was released, with the settings that version
 * reads. Every release of the framework is tagged so; a version that is
 * not released yet has no tag, and its link leads nowhere.
 */
export class StarterConfigFile
{
    /**
     * The starter's `config/` folder in the Voltis repository, at the
     * running framework's release tag.
     */
    public static readonly REPOSITORY_FOLDER_ADDRESS: string =
        `https://github.com/PointOneLabs/Voltis-Framework/blob/voltis@${VOLTIS_VERSION}/packages/create-voltis/template/config`;

    /**
     * The sentences that say where a complete `config/<fileName>` is,
     * and what to do with it. `fileName` is the file's name inside the
     * `config/` folder, such as `app.ts`.
     */
    public static whereToFind(fileName: string): string
    {
        return `A new app made with 'bun create voltis' has a complete 'config/${fileName}', ` +
            `as does the starter in the Voltis repository: ${StarterConfigFile.REPOSITORY_FOLDER_ADDRESS}/${fileName}. ` +
            "Copy the missing setting from it, or the whole file if your app has none, then start the app again.";
    }
}
