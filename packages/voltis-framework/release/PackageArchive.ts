import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { isAbsolute as isAbsolutePath, join as joinPath } from "node:path";
import { PackageArchiveError } from "./Errors/PackageArchiveError";

/**
 * Packs a package folder into the one file a registry takes, and
 * unpacks such a file again.
 *
 * Packing is `bun pm pack`, run by the Bun that runs this code. It
 * takes the files the package's `files` list names, and it is told to
 * run none of the package's scripts.
 */
export class PackageArchive
{
    /**
     * Pack the package at `packageRootPath` into a file in
     * `destinationDirectoryPath`, and hand back that file's path.
     */
    public static async pack(packageRootPath: string, destinationDirectoryPath: string): Promise<string>
    {
        await mkdir(destinationDirectoryPath, { recursive: true });

        // `--quiet` leaves one line, which names the packed file. A line
        // that is not a full path is read as a name in the destination.
        const printedOutput = await PackageArchive.runToSuccess(
            "Packing the package",
            [process.execPath, "pm", "pack", "--destination", destinationDirectoryPath, "--ignore-scripts", "--quiet"],
            packageRootPath
        );
        const printedFile = printedOutput.trim().split("\n").at(-1)?.trim() ?? "";
        const archiveFilePath = isAbsolutePath(printedFile) ? printedFile : joinPath(destinationDirectoryPath, printedFile);

        if (printedFile.length === 0 || existsSync(archiveFilePath) === false)
        {
            throw new PackageArchiveError("Packing the package", 0, `It named no file that exists:\n${printedOutput}`);
        }

        return archiveFilePath;
    }

    /**
     * Unpack a packed file into `directoryPath`, so that the package's
     * own files (`package.json`, `src/`) sit directly in that folder.
     */
    public static async unpackInto(archiveFilePath: string, directoryPath: string): Promise<void>
    {
        await mkdir(directoryPath, { recursive: true });

        // A packed file holds its files under one folder, `package/`.
        await PackageArchive.runToSuccess(
            "Unpacking the packed file",
            ["tar", "-xzf", archiveFilePath, "-C", directoryPath, "--strip-components", "1"],
            directoryPath
        );
    }

    private static async runToSuccess(
        stepName: string,
        commandLine: readonly string[],
        workingDirectoryPath: string
    ): Promise<string>
    {
        const stepProcess = Bun.spawn([...commandLine], { cwd: workingDirectoryPath, stdout: "pipe", stderr: "pipe" });
        const [exitCode, printedOutput, printedErrors] = await Promise.all([
            stepProcess.exited,
            new Response(stepProcess.stdout).text(),
            new Response(stepProcess.stderr).text(),
        ]);

        if (exitCode !== 0)
        {
            throw new PackageArchiveError(stepName, exitCode, `${printedOutput}\n${printedErrors}`.trim());
        }

        return printedOutput;
    }
}
