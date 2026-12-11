import { fileURLToPath } from "node:url";
import { ControlCharacterSanitiser } from "#voltis/modules/Console/Io/ControlCharacterSanitiser";
import { PackageBuilder } from "./PackageBuilder";

/**
 * What `bun run build:package` runs: it builds the file that is
 * published, with the framework's source, its declaration files and
 * the manifest that leads to them, and prints where the file is. It
 * exits with code 1 when the file could not be built.
 *
 * It runs from the repository and is never part of a bundle, so it
 * finds the framework's folder from its own location.
 */
const frameworkRootPath = fileURLToPath(new URL("..", import.meta.url));
const buildResult = await PackageBuilder.forFramework(frameworkRootPath).build();

// Each outcome is named with the report that belongs to it, so an
// outcome added to the build fails to compile here until it has one.
switch (buildResult.outcome)
{
    case "built":
        console.log(`Built ${ControlCharacterSanitiser.sanitise(buildResult.archiveFilePath)}`);
        console.log("This file is what a release publishes: bun publish <file>");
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
            "The package was not built: its declaration files could not be built from the files that ship. " +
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
