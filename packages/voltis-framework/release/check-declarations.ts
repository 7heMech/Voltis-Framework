import { fileURLToPath } from "node:url";
import { ControlCharacterSanitiser } from "#voltis/modules/Console/Io/ControlCharacterSanitiser";
import { DeclarationCheck } from "./DeclarationCheck";

/**
 * What `bun run typecheck:declarations` runs: the framework's tests and
 * test helpers, type-checked against the declaration files a release
 * builds, in place of the source. It prints what the compiler reported
 * and exits with code 1 when the check fails.
 *
 * It runs from the repository and is never part of a bundle, so it
 * finds the framework's folder from its own location.
 */
const frameworkRootPath = fileURLToPath(new URL("..", import.meta.url));
const checkResult = await DeclarationCheck.forFramework(frameworkRootPath).run();

if (checkResult.outcome !== "passed")
{
    // The compiler's lines quote names and text from source files, so
    // each is printed without control characters.
    for (const diagnostic of checkResult.diagnostics)
    {
        console.error(ControlCharacterSanitiser.sanitise(diagnostic));
    }

    console.error("");
    process.exitCode = 1;
}

// Each outcome is named with the report that belongs to it, so an
// outcome added to the check fails to compile here until it has one.
switch (checkResult.outcome)
{
    case "passed":
        console.log("The framework's tests type-check against its declaration files.");
        break;

    case "declarations-not-built":
        console.error(
            "The declaration files could not be built, so nothing was checked against them. " +
            "The errors above are from the source that ships, compiled on its own."
        );
        break;

    case "failed":
        console.error(
            "The framework's tests do not type-check against its declaration files, though they do against its source. " +
            "An installed application reads the declarations, so it would see these differences.\n" +
            "An 'Unused @ts-expect-error directive' (TS2578) is a refusal the declarations lost. The usual cause is a " +
            "member that exists only to carry a type and is declared private: a declaration file drops a private " +
            "member's type. Declare it protected."
        );
        break;

    default:
    {
        const unhandledResult: never = checkResult;

        throw new Error(`The declarations check ended in a way this script has no report for: ${JSON.stringify(unhandledResult)}`);
    }
}
