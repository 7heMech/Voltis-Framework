import { fileURLToPath } from "node:url";
import { ControlCharacterSanitiser } from "#voltis/modules/Console/Io/ControlCharacterSanitiser";
import type { UnreleasedChanges } from "./Types/UnreleasedChanges";
import { UnreleasedChangeFinder } from "./UnreleasedChangeFinder";

/**
 * What `bun run release:status` runs: for each package a release
 * publishes, the commits since its newest release tag that change a file
 * it ships (`UnreleasedChangeFinder` says which files those are). It reads
 * `master` unless given a branch, tag or commit to read instead
 * (`bun run release:status my-branch`), and never reads the working tree.
 *
 * It runs from the repository and is never part of a bundle, so it finds
 * the repository's root from its own location.
 */

const DEFAULT_REF = "master";

/** The most commits printed for one package; the rest are counted. */
const MOST_COMMITS_SHOWN = 40;

const PACKAGE_FOLDERS: readonly string[] = ["packages/voltis-framework", "packages/create-voltis"];

/** Reads the one optional argument, the ref to read. A ref that starts with `-` would reach git as an option, so it is refused. */
function readRef(commandLineArguments: readonly string[]): string
{
    if (commandLineArguments.length > 1 || commandLineArguments.some((argument) => argument.startsWith("-")))
    {
        console.error("Usage: bun run release:status [branch, tag or commit]");
        console.error(`It reads ${DEFAULT_REF} when given nothing.`);
        process.exit(1);
    }

    return commandLineArguments[0] ?? DEFAULT_REF;
}

/** Prints one package's status. Tags and commit subjects come from git, so each is printed without control characters. */
function printStatus(changes: UnreleasedChanges, ref: string): void
{
    const commitCount = changes.commits.length;
    const commitWord = commitCount === 1 ? "commit" : "commits";

    console.log(`${changes.packageName} (package.json: ${ControlCharacterSanitiser.sanitise(changes.versionAtRef)})`);

    switch (changes.outcome)
    {
        case "released":
        {
            const latestTag = ControlCharacterSanitiser.sanitise(changes.latestTag);
            const releasedVersion = latestTag.slice(latestTag.lastIndexOf("@") + 1);

            console.log(commitCount === 0
                ? `  Nothing on ${ref} since ${latestTag} changes what it ships.`
                : `  ${commitCount} ${commitWord} on ${ref} since ${latestTag} change what it ships:`);

            if (releasedVersion !== changes.versionAtRef)
            {
                console.log(`  Its package.json already says ${ControlCharacterSanitiser.sanitise(changes.versionAtRef)}, which is not tagged yet.`);
            }

            break;
        }

        case "never-released":
            console.log(`  Never released: ${ref} holds no ${changes.packageName}@ tag. ${commitCount} ${commitWord} change what it ships.`);
            break;

        default:
        {
            const unhandledChanges: never = changes;

            throw new Error(`release:status has no report for: ${JSON.stringify(unhandledChanges)}`);
        }
    }

    if (changes.outcome === "released")
    {
        for (const commit of changes.commits.slice(0, MOST_COMMITS_SHOWN))
        {
            console.log(`    ${ControlCharacterSanitiser.sanitise(commit.shortHash)} ${ControlCharacterSanitiser.sanitise(commit.subject)}`);
        }

        if (commitCount > MOST_COMMITS_SHOWN)
        {
            console.log(`    and ${commitCount - MOST_COMMITS_SHOWN} more`);
        }
    }

    console.log("");
}

const ref = readRef(process.argv.slice(2));
const finder = new UnreleasedChangeFinder(fileURLToPath(new URL("../../..", import.meta.url)));

for (const packageFolder of PACKAGE_FOLDERS)
{
    printStatus(await finder.findFor(packageFolder, ref), ControlCharacterSanitiser.sanitise(ref));
}
