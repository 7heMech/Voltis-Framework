import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { StarterConfigFile } from "#voltis/modules/Config/StarterConfigFile";
import { ShippedConfigFile } from "#voltis/modules/Testing/Internal/Config/ShippedConfigFile";

/**
 * The closing sentences every config-missing error ends with. The
 * reader of such an error has an installed application, where the
 * repository's own folders do not exist, so this file pins that the
 * sentences name a file the reader can reach, and that the address they
 * give leads to the starter's real file: the repository the framework's
 * package.json names, at the tag of the framework's own version, and the
 * folder the starter's config files are in.
 */

type FrameworkManifest = {
    readonly version: string;
    readonly repository: { readonly url: string };
};

const REPOSITORY_ROOT = fileURLToPath(new URL("../../../../../../../", import.meta.url));
const FRAMEWORK_MANIFEST_PATH = fileURLToPath(new URL("../../../../../package.json", import.meta.url));
const FRAMEWORK_MANIFEST = JSON.parse(readFileSync(FRAMEWORK_MANIFEST_PATH, "utf-8")) as FrameworkManifest;
const RELEASE_TAG_PATH_MARKER = `/blob/voltis@${FRAMEWORK_MANIFEST.version}/`;

describe("StarterConfigFile", () =>
{
    describe("the sentences", () =>
    {
        test("name the file in a new app and its address in the repository, and say what to do with it", () =>
        {
            expect(StarterConfigFile.whereToFind("auth.ts")).toBe(
                "A new app made with 'bun create voltis' has a complete 'config/auth.ts', as does the starter in " +
                `the Voltis repository: https://github.com/PointOneLabs/Voltis-Framework/blob/voltis@${FRAMEWORK_MANIFEST.version}` +
                "/packages/create-voltis/template/config/auth.ts. " +
                "Copy the missing setting from it, or the whole file if your app has none, then start the app again."
            );
        });

        test("name no folder that only the repository has, which an installed application cannot reach", () =>
        {
            const sentences = StarterConfigFile.whereToFind("auth.ts");

            expect(sentences.replace(StarterConfigFile.REPOSITORY_FOLDER_ADDRESS, "")).not.toContain("packages/");
        });
    });

    describe("the address", () =>
    {
        test("is in the repository the framework's package.json names, at the tag of the framework's own version", () =>
        {
            expect(StarterConfigFile.REPOSITORY_FOLDER_ADDRESS).toStartWith(`${FRAMEWORK_MANIFEST.repository.url}${RELEASE_TAG_PATH_MARKER}`);
        });

        test("leads to a real file for every config file the starter ships", () =>
        {
            const folderInTheRepository = StarterConfigFile.REPOSITORY_FOLDER_ADDRESS.split(RELEASE_TAG_PATH_MARKER)[1] ?? "";
            const starterFiles = ShippedConfigFile.fileNamesShippedBy(ShippedConfigFile.TEMPLATE_PATH);
            const filesNotFound = starterFiles.filter(
                (fileName) => existsSync(`${REPOSITORY_ROOT}${folderInTheRepository}/${fileName}`) === false
            );

            // A list that found no files would pass this for the wrong reason.
            expect(starterFiles).toContain("app.ts");
            expect(folderInTheRepository).toBe("packages/create-voltis/template/config");
            expect(filesNotFound).toEqual([]);
        });
    });
});
