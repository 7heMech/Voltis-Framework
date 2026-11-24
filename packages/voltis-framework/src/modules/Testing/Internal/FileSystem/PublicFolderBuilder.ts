import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname as dirnamePath, join as joinPath } from "node:path";
import type { Instant } from "@voltis/modules/DateTime/Instant";
import { FileStamps } from "@voltis/modules/Testing/Internal/FileSystem/FileStamps";

/**
 * An application root in a temp dir with a `public/` folder a test
 * fills: files with their content and modification time, dotfiles and
 * dot folders at any depth, a `.well-known` folder, symbolic links to a
 * file or a folder inside or outside the folder, a broken link, and a
 * folder that cannot be read. It is the input the public file index
 * walks, written for real, since what is under test is how the walk
 * treats what is on disk.
 *
 * Every root made is removed by `removeAll()`, which a suite calls in
 * an `afterEach`. A folder made unreadable is made readable again first,
 * so the removal never fails.
 *
 * A process run as root reads a folder whatever its mode, so a case
 * that needs an unreadable folder skips itself where
 * `canMakeFoldersUnreadable()` is false, as it is in the dev container.
 */
export class PublicFolderBuilder
{
    public static readonly displayName: string = "PublicFolderBuilder";

    private static readonly builtRoots: Set<string> = new Set<string>();
    private static readonly unreadableFolders: Set<string> = new Set<string>();

    /** The application's root folder, which holds `public/`. */
    public readonly applicationRoot: string;

    /** The absolute path of `public/`, which exists once the builder is made. */
    public readonly publicFolder: string;

    private constructor(applicationRoot: string)
    {
        this.applicationRoot = applicationRoot;
        this.publicFolder = joinPath(applicationRoot, "public");
        mkdirSync(this.publicFolder, { recursive: true });
    }

    public static create(): PublicFolderBuilder
    {
        const applicationRoot = mkdtempSync(joinPath(tmpdir(), "voltis-public-folder-"));

        PublicFolderBuilder.builtRoots.add(applicationRoot);

        return new PublicFolderBuilder(applicationRoot);
    }

    /** Removes every root made, making any unreadable folder readable first. */
    public static removeAll(): void
    {
        for (const unreadableFolder of PublicFolderBuilder.unreadableFolders)
        {
            chmodSync(unreadableFolder, 0o755);
        }

        PublicFolderBuilder.unreadableFolders.clear();

        for (const applicationRoot of PublicFolderBuilder.builtRoots)
        {
            rmSync(applicationRoot, { recursive: true, force: true });
        }

        PublicFolderBuilder.builtRoots.clear();
    }

    /** Whether this process can be refused a folder's contents: false for a process run as root. */
    public static canMakeFoldersUnreadable(): boolean
    {
        return process.getuid === undefined || process.getuid() !== 0;
    }

    /** The absolute path of `relativePath` under `public/`. */
    public pathOf(relativePath: string): string
    {
        return joinPath(this.publicFolder, relativePath);
    }

    /** Writes a file under `public/`, making its folders, with its modification time when one is given. */
    public file(relativePath: string, content: string | Uint8Array = "", options: { readonly modifiedAt?: Instant } = {}): this
    {
        const filePath = this.pathOf(relativePath);

        mkdirSync(dirnamePath(filePath), { recursive: true });
        writeFileSync(filePath, content);

        if (options.modifiedAt !== undefined)
        {
            FileStamps.setModifiedAt(filePath, options.modifiedAt);
        }

        return this;
    }

    /** Makes a folder under `public/`, with nothing in it. */
    public folder(relativePath: string): this
    {
        mkdirSync(this.pathOf(relativePath), { recursive: true });

        return this;
    }

    /** Writes a file beside `public/`, in the application's root, and gives its absolute path, to link to. */
    public outsideFile(relativePath: string, content: string = "outside the public folder"): string
    {
        const filePath = joinPath(this.applicationRoot, relativePath);

        mkdirSync(dirnamePath(filePath), { recursive: true });
        writeFileSync(filePath, content);

        return filePath;
    }

    /** Makes a folder beside `public/`, holding one file, and gives the folder's absolute path, to link to. */
    public outsideFolder(relativePath: string): string
    {
        const folderPath = joinPath(this.applicationRoot, relativePath);

        mkdirSync(folderPath, { recursive: true });
        writeFileSync(joinPath(folderPath, "secret.txt"), "outside the public folder");

        return folderPath;
    }

    /** Makes a symbolic link under `public/` to a file, at an absolute path or one under `public/`. */
    public linkToFile(relativePath: string, targetPath: string): this
    {
        return this.link(relativePath, targetPath, "file");
    }

    /** Makes a symbolic link under `public/` to a folder. */
    public linkToFolder(relativePath: string, targetPath: string): this
    {
        return this.link(relativePath, targetPath, "dir");
    }

    /** Makes a symbolic link under `public/` to a path that does not exist. */
    public brokenLink(relativePath: string): this
    {
        return this.link(relativePath, joinPath(this.applicationRoot, "no-such-file"), "file");
    }

    /** Makes a folder under `public/`, holding one file, that this process cannot read. */
    public unreadableFolder(relativePath: string): this
    {
        const folderPath = this.pathOf(relativePath);

        mkdirSync(folderPath, { recursive: true });
        writeFileSync(joinPath(folderPath, "hidden.txt"), "unreadable");
        chmodSync(folderPath, 0o000);
        PublicFolderBuilder.unreadableFolders.add(folderPath);

        return this;
    }

    private link(relativePath: string, targetPath: string, linkType: "file" | "dir"): this
    {
        const linkPath = this.pathOf(relativePath);

        mkdirSync(dirnamePath(linkPath), { recursive: true });
        symlinkSync(targetPath, linkPath, linkType);

        return this;
    }
}
