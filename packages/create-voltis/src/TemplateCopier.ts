import { cp, readFile, rename, writeFile } from "node:fs/promises";
import { basename, join as joinPath } from "node:path";

import type { ProjectName } from "./ProjectName";

/**
 * Copies the starter into a new app's folder and writes in what belongs
 * to this app: its name, its package's name and the `voltis` entry its
 * `package.json` declares.
 *
 * The starter ships its ignore file as `gitignore`, since a packed
 * package leaves out a file named `.gitignore`, and the copy is named
 * `.gitignore`. Every other file is copied byte for byte. Then the
 * `package.json` is rewritten as JSON, so any value can go in its
 * entries, and `{{applicationName}}` is replaced in the files that name
 * the app. `ProjectName` admits no character a `.env` file or a string in
 * TypeScript would need escaped, so the name is written as it is.
 */
export class TemplateCopier
{
    /** The files that name the app, by their path in the starter. */
    public static readonly FILES_NAMING_THE_APPLICATION: readonly string[] = [".env.example", "env.schema.ts", "config/app.ts"];

    public static readonly APPLICATION_NAME_PLACEHOLDER: string = "{{applicationName}}";

    /** The name the starter's ignore file has in the package, and in the repository. */
    public static readonly SHIPPED_IGNORE_FILE_NAME: string = "gitignore";

    /**
     * What is never copied: installed packages, the lockfile `bun install`
     * writes when it is run in the starter's folder, and the folder file
     * macOS writes. None of them is in a packed starter, and each can be
     * in the repository's copy, which the command runs from in
     * development. A new app writes its own lockfile when its
     * dependencies are installed.
     */
    private static readonly NEVER_COPIED_NAMES: ReadonlySet<string> = new Set(["node_modules", "bun.lock", ".DS_Store"]);

    private readonly templateRoot: string;

    public constructor(templateRoot: string)
    {
        this.templateRoot = templateRoot;
    }

    /** Copies the starter into `targetRoot`, which is new or an empty folder. */
    public async copyInto(targetRoot: string, projectName: ProjectName, voltisSpecifier: string): Promise<void>
    {
        await cp(this.templateRoot, targetRoot, {
            recursive: true,
            filter: (sourcePath) => TemplateCopier.NEVER_COPIED_NAMES.has(basename(sourcePath)) === false,
        });
        await rename(joinPath(targetRoot, TemplateCopier.SHIPPED_IGNORE_FILE_NAME), joinPath(targetRoot, ".gitignore"));
        await this.writePackageManifest(targetRoot, projectName, voltisSpecifier);

        for (const relativePath of TemplateCopier.FILES_NAMING_THE_APPLICATION)
        {
            await this.writeApplicationName(joinPath(targetRoot, relativePath), relativePath, projectName);
        }
    }

    private async writePackageManifest(targetRoot: string, projectName: ProjectName, voltisSpecifier: string): Promise<void>
    {
        const manifestPath = joinPath(targetRoot, "package.json");
        const manifest: unknown = JSON.parse(await readFile(manifestPath, "utf-8"));

        if (TemplateCopier.isManifestDeclaringVoltis(manifest) === false)
        {
            throw new Error("The starter's package.json does not declare voltis among its dependencies.");
        }

        manifest.name = projectName.packageName;
        manifest.dependencies.voltis = voltisSpecifier;

        await writeFile(manifestPath, `${JSON.stringify(manifest, null, 4)}\n`, "utf-8");
    }

    private async writeApplicationName(filePath: string, relativePath: string, projectName: ProjectName): Promise<void>
    {
        const contents = await readFile(filePath, "utf-8");

        if (contents.includes(TemplateCopier.APPLICATION_NAME_PLACEHOLDER) === false)
        {
            throw new Error(`The starter's ${relativePath} does not hold ${TemplateCopier.APPLICATION_NAME_PLACEHOLDER}, where the app's name is written.`);
        }

        await writeFile(filePath, contents.replaceAll(TemplateCopier.APPLICATION_NAME_PLACEHOLDER, projectName.value), "utf-8");
    }

    private static isManifestDeclaringVoltis(manifest: unknown): manifest is { name: unknown; dependencies: Record<string, unknown> }
    {
        if (typeof manifest !== "object" || manifest === null || Array.isArray(manifest))
        {
            return false;
        }

        const dependencies = (manifest as { readonly dependencies?: unknown }).dependencies;

        return typeof dependencies === "object" && dependencies !== null && Object.hasOwn(dependencies, "voltis");
    }
}
