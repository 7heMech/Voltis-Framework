import { fileURLToPath } from "node:url";
import { ControlCharacterSanitiser } from "#voltis/modules/Console/Io/ControlCharacterSanitiser";
import { PackageBuilder } from "./PackageBuilder";

/**
 * What `bun run build:package` runs: it builds the two files a release
 * publishes, one after the other, and prints how each build ended.
 *
 * - `voltis`: the framework's source, its docs, its declaration files
 *   and the manifest that leads to them, in the framework's `dist/`.
 * - `create-voltis`: the command and the starter it copies, in its own
 *   package's `dist/`.
 *
 * A build that is refused does not stop the other package's build, and
 * the script exits with code 1 when either file could not be built.
 *
 * It runs from the repository and is never part of a bundle, so it
 * finds both packages' folders from its own location.
 */
const packageBuilds = [
    {
        packageName: "voltis",
        builder: PackageBuilder.forFramework(fileURLToPath(new URL("..", import.meta.url))),
    },
    {
        packageName: "create-voltis",
        builder: PackageBuilder.forCreateVoltis(fileURLToPath(new URL("../../create-voltis", import.meta.url))),
    },
];
let builtPackageCount = 0;

for (const packageBuild of packageBuilds)
{
    const buildResult = await packageBuild.builder.build();

    // Each outcome is named with the report that belongs to it, so an
    // outcome added to the build fails to compile here until it has one.
    switch (buildResult.outcome)
    {
        case "built":
            builtPackageCount += 1;
            console.log(`Built ${packageBuild.packageName}: ${ControlCharacterSanitiser.sanitise(buildResult.archiveFilePath)}`);
            break;

        case "untracked-files-packed":
            // A file's name is outside this script's control, so each is
            // printed without control characters.
            for (const untrackedFile of buildResult.untrackedFiles)
            {
                console.error(ControlCharacterSanitiser.sanitise(untrackedFile));
            }

            console.error("");
            console.error(
                `The ${packageBuild.packageName} package was not built: a pack takes every file in the folders its 'files' list names, ` +
                "and git does not track the files above. Remove each one, or add it to git, then build again."
            );
            process.exitCode = 1;
            break;

        case "declarations-not-built":
            // The compiler's lines quote names and text from source files,
            // so each is printed without control characters.
            for (const diagnostic of buildResult.diagnostics)
            {
                console.error(ControlCharacterSanitiser.sanitise(diagnostic));
            }

            console.error("");
            console.error(
                `The ${packageBuild.packageName} package was not built: its declaration files could not be built from the files that ship. ` +
                "A shipped file that imports a file the 'files' list leaves out is one cause."
            );
            process.exitCode = 1;
            break;

        default:
        {
            const unhandledResult: never = buildResult;

            throw new Error(`The package build ended in a way this script has no report for: ${JSON.stringify(unhandledResult)}`);
        }
    }
}

if (builtPackageCount === packageBuilds.length)
{
    console.log("");
    console.log("These files are what a release publishes, voltis first, each with: bun publish <file>");
}
