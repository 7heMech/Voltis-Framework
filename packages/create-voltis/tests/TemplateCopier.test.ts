import { describe, expect, test } from "bun:test";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join as joinPath, relative as relativePath } from "node:path";
import { fileURLToPath } from "node:url";

import { TemporaryFolders } from "#voltis/modules/Testing/Internal/FileSystem/TemporaryFolders";

import { ProjectName } from "../src/ProjectName";
import { TemplateCopier } from "../src/TemplateCopier";

/**
 * The copy of the starter a new app is made from, against the real
 * starter. Every file must arrive, the ignore file under the name git
 * reads, and no placeholder may be left for the app to trip on: the
 * name in `package.json`, the `voltis` entry, and `APP_NAME` in the
 * three files that name the app. A starter that has lost a placeholder
 * fails the copy, naming the file, rather than making an app without it.
 */

const TEMPLATE_ROOT = fileURLToPath(new URL("../template/", import.meta.url));

const PLACEHOLDERS: readonly string[] = ["{{applicationName}}", "{{packageName}}", "{{voltisVersion}}"];

/** The names the copier never copies, wherever they sit in the starter. */
const NEVER_COPIED_NAMES: readonly string[] = ["node_modules", "bun.lock", ".DS_Store"];

TemporaryFolders.installTeardown();

/** Every file under a folder, as paths relative to it, sorted, leaving out what the copier never copies. */
async function filesUnder(folderPath: string): Promise<readonly string[]>
{
    const entries = await readdir(folderPath, { recursive: true, withFileTypes: true });

    return entries
        .filter((entry) => entry.isFile())
        .map((entry) => relativePath(folderPath, joinPath(entry.parentPath, entry.name)))
        .filter((filePath) => filePath.split("/").some((segment) => NEVER_COPIED_NAMES.includes(segment)) === false)
        .sort();
}

function projectNamed(givenName: string): ProjectName
{
    const reading = ProjectName.read(givenName);

    if (reading.outcome === "refused")
    {
        throw new Error(reading.reason);
    }

    return reading.value;
}

/** A small starter of the real one's shape, written into a temporary folder, with the files a case gives over it. */
async function writeSmallStarter(files: Readonly<Record<string, string>> = {}): Promise<string>
{
    const starterRoot = await TemporaryFolders.create("voltis-create-voltis-starter-");
    const starterFiles: Record<string, string> = {
        "gitignore": "node_modules/\n",
        "package.json": "{\n    \"name\": \"{{packageName}}\",\n    \"dependencies\": {\n        \"voltis\": \"{{voltisVersion}}\"\n    }\n}\n",
        ".env.example": "APP_NAME=\"{{applicationName}}\"\n",
        "env.schema.ts": "export const name = '{{applicationName}}';\n",
        "config/app.ts": "export const name = '{{applicationName}}';\n",
        ...files,
    };

    for (const [relativeFilePath, contents] of Object.entries(starterFiles))
    {
        await mkdir(joinPath(starterRoot, relativeFilePath, ".."), { recursive: true });
        await writeFile(joinPath(starterRoot, relativeFilePath), contents, "utf-8");
    }

    return starterRoot;
}

describe("TemplateCopier, over the real starter", () =>
{
    test("copies every file of the starter, with its gitignore named .gitignore", async () =>
    {
        const targetRoot = joinPath(await TemporaryFolders.create("voltis-create-voltis-copy-"), "my-app");

        await new TemplateCopier(TEMPLATE_ROOT).copyInto(targetRoot, projectNamed("my-app"), "~0.1.0");

        const expectedFiles = (await filesUnder(TEMPLATE_ROOT))
            .map((filePath) => filePath === TemplateCopier.SHIPPED_IGNORE_FILE_NAME ? ".gitignore" : filePath)
            .sort();

        expect(await filesUnder(targetRoot)).toEqual(expectedFiles);
        expect(expectedFiles).toEqual(expect.arrayContaining([".gitignore", ".env.example", "storage/logs/.gitkeep", "public/favicon.ico"]));
    });

    test("writes the package's name in lower case and the voltis entry, and leaves the rest of package.json as the starter has it", async () =>
    {
        const targetRoot = joinPath(await TemporaryFolders.create("voltis-create-voltis-copy-"), "My.App");

        await new TemplateCopier(TEMPLATE_ROOT).copyInto(targetRoot, projectNamed("My.App"), "file:/tmp/voltis-0.1.0.tgz");

        const writtenText = await readFile(joinPath(targetRoot, "package.json"), "utf-8");
        const starterManifest = JSON.parse(await readFile(joinPath(TEMPLATE_ROOT, "package.json"), "utf-8")) as { dependencies: Record<string, string> };

        expect(JSON.parse(writtenText)).toEqual({
            ...starterManifest,
            name: "my.app",
            dependencies: { ...starterManifest.dependencies, voltis: "file:/tmp/voltis-0.1.0.tgz" },
        });
        expect(writtenText.startsWith("{\n    \"name\": \"my.app\",\n")).toBe(true);
        expect(writtenText.endsWith("}\n")).toBe(true);
    });

    test.each(TemplateCopier.FILES_NAMING_THE_APPLICATION)("writes the app's name, as it was given, in place of the placeholder in %s, and changes nothing else there", async (relativeFilePath) =>
    {
        const targetRoot = joinPath(await TemporaryFolders.create("voltis-create-voltis-copy-"), "My.App");

        await new TemplateCopier(TEMPLATE_ROOT).copyInto(targetRoot, projectNamed("My.App"), "~0.1.0");

        const starterText = await readFile(joinPath(TEMPLATE_ROOT, relativeFilePath), "utf-8");

        expect(await readFile(joinPath(targetRoot, relativeFilePath), "utf-8")).toBe(starterText.replaceAll(TemplateCopier.APPLICATION_NAME_PLACEHOLDER, "My.App"));
    });

    test("leaves no placeholder in any file of the app", async () =>
    {
        const targetRoot = joinPath(await TemporaryFolders.create("voltis-create-voltis-copy-"), "my-app");

        await new TemplateCopier(TEMPLATE_ROOT).copyInto(targetRoot, projectNamed("my-app"), "~0.1.0");

        const filesHoldingAPlaceholder: string[] = [];

        for (const filePath of await filesUnder(targetRoot))
        {
            const contents = await readFile(joinPath(targetRoot, filePath), "utf-8");

            if (PLACEHOLDERS.some((placeholder) => contents.includes(placeholder)))
            {
                filesHoldingAPlaceholder.push(filePath);
            }
        }

        expect(filesHoldingAPlaceholder).toEqual([]);
    });

    test("copies a file that is not text, the favicon, byte for byte", async () =>
    {
        const targetRoot = joinPath(await TemporaryFolders.create("voltis-create-voltis-copy-"), "my-app");

        await new TemplateCopier(TEMPLATE_ROOT).copyInto(targetRoot, projectNamed("my-app"), "~0.1.0");

        expect(await readFile(joinPath(targetRoot, "public/favicon.ico"))).toEqual(await readFile(joinPath(TEMPLATE_ROOT, "public/favicon.ico")));
    });

    test("the starter names the app only in the files the copier writes the name into, so no placeholder is left unwritten", async () =>
    {
        const filesNamingTheApplication: string[] = [];

        for (const filePath of await filesUnder(TEMPLATE_ROOT))
        {
            if ((await readFile(joinPath(TEMPLATE_ROOT, filePath), "utf-8")).includes(TemplateCopier.APPLICATION_NAME_PLACEHOLDER))
            {
                filesNamingTheApplication.push(filePath);
            }
        }

        expect(filesNamingTheApplication.sort()).toEqual([...TemplateCopier.FILES_NAMING_THE_APPLICATION].sort());
    });
});

describe("TemplateCopier, over a small starter", () =>
{
    test("copies into an empty folder that already exists", async () =>
    {
        const starterRoot = await writeSmallStarter();
        const targetRoot = await TemporaryFolders.create("voltis-create-voltis-copy-");

        await new TemplateCopier(starterRoot).copyInto(targetRoot, projectNamed("my-app"), "~0.1.0");

        expect(await filesUnder(targetRoot)).toEqual([".env.example", ".gitignore", "config/app.ts", "env.schema.ts", "package.json"]);
    });

    test("never copies installed packages, a lockfile an install in the starter's folder wrote, or the folder file macOS writes", async () =>
    {
        // A lockfile in the starter would pin the versions of the day it
        // was written, and the new app's install would read it.
        const starterRoot = await writeSmallStarter({
            "node_modules/some-package/index.js": "export {};\n",
            "bun.lock": "{}\n",
            ".DS_Store": "finder",
            "modules/.DS_Store": "finder",
        });
        const targetRoot = joinPath(await TemporaryFolders.create("voltis-create-voltis-copy-"), "my-app");

        await new TemplateCopier(starterRoot).copyInto(targetRoot, projectNamed("my-app"), "~0.1.0");

        const copiedEntries = await readdir(targetRoot, { recursive: true });

        expect(copiedEntries).toContain("package.json");
        expect(copiedEntries.filter((entryPath) => entryPath.split("/").some((segment) => NEVER_COPIED_NAMES.includes(segment)))).toEqual([]);
    });

    test("fails, naming the file, when a file that names the app has lost its placeholder", async () =>
    {
        const starterRoot = await writeSmallStarter({ "config/app.ts": "export const name = 'Fixed';\n" });
        const targetRoot = joinPath(await TemporaryFolders.create("voltis-create-voltis-copy-"), "my-app");

        await expect(new TemplateCopier(starterRoot).copyInto(targetRoot, projectNamed("my-app"), "~0.1.0"))
            .rejects.toThrow("The starter's config/app.ts does not hold {{applicationName}}");
    });

    test("fails when the starter's package.json declares no voltis entry to write", async () =>
    {
        const starterRoot = await writeSmallStarter({ "package.json": "{ \"name\": \"{{packageName}}\", \"dependencies\": {} }\n" });
        const targetRoot = joinPath(await TemporaryFolders.create("voltis-create-voltis-copy-"), "my-app");

        await expect(new TemplateCopier(starterRoot).copyInto(targetRoot, projectNamed("my-app"), "~0.1.0"))
            .rejects.toThrow("The starter's package.json does not declare voltis among its dependencies.");
    });
});
