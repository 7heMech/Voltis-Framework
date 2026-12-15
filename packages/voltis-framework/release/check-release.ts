import { fileURLToPath } from "node:url";
import { ControlCharacterSanitiser } from "#voltis/modules/Console/Io/ControlCharacterSanitiser";
import { SubprocessApp } from "#voltis/modules/Testing/Internal/Process/SubprocessApp";
import { InstalledAppCheck } from "./InstalledAppCheck";

/**
 * What `bun run check:release` runs: the files a release
 * publishes, built, installed as a developer installs them, and the app
 * `create-voltis` makes from them type-checked, opened in an editor,
 * built and served (`InstalledAppCheck` lists the steps). It prints each
 * step as it runs, and exits with code 1 when a step fails, printing
 * what the step found and where the app was kept.
 *
 * It needs the network, for the app's dependencies from the registry.
 * Ctrl+C stops the check and every process it started, and leaves its
 * folder in the system's temporary folder.
 *
 * It runs from the repository and is never part of a bundle, so it
 * finds both packages' folders from its own location.
 */

/**
 * The processes the check starts run in process groups of their own,
 * which a terminal's Ctrl+C does not reach, so they are stopped here.
 */
process.once("SIGINT", async () =>
{
    console.error("");
    console.error("Stopped. Ending the processes the check started.");
    await SubprocessApp.terminateAll();
    process.exit(130);
});

const checkResult = await new InstalledAppCheck({
    frameworkRootPath: fileURLToPath(new URL("..", import.meta.url)),
    createVoltisRootPath: fileURLToPath(new URL("../../create-voltis", import.meta.url)),
    reporter: {
        stepStarted: function(description: string): void
        {
            console.log(`- ${description}`);
        },
        stepPassed: function(elapsedMs: number): void
        {
            console.log(`  passed in ${(elapsedMs / 1_000).toFixed(1)}s`);
        },
    },
}).run();

/**
 * Each outcome is named with the report that belongs to it, so an
 * outcome added to the check fails to compile here until it has one.
 */
switch (checkResult.outcome)
{
    case "passed":
        console.log("");
        console.log("The installed app passed every step. The files in the two dist/ folders are the ones it was made from.");
        break;

    case "failed":
        // The detail quotes what the commands and the app printed, so it
        // is printed without control characters.
        console.error("  failed:");
        console.error(ControlCharacterSanitiser.sanitiseMultiline(checkResult.detail));
        console.error("");
        console.error(`The check stopped at: ${checkResult.failedStep}.`);
        console.error(`The app, and the files it was made from, are in ${ControlCharacterSanitiser.sanitise(checkResult.workFolderPath)}.`);
        process.exitCode = 1;
        break;

    default:
    {
        const unhandledResult: never = checkResult;

        throw new Error(`The installed-app check ended in a way this script has no report for: ${JSON.stringify(unhandledResult)}`);
    }
}
