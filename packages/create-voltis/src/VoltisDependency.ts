import { statSync } from "node:fs";
import { resolve as resolvePath } from "node:path";

import type { Reading } from "./Types/Reading";

/**
 * The `voltis` entry a new app's `package.json` declares.
 *
 * By default it is the patch releases of the command's own minor:
 * `create-voltis` keeps its major and minor equal to the framework's, so
 * `create-voltis@0.1.3` writes `~0.1.0`, and the app installs the newest
 * `0.1.x`. The `--voltis` option replaces it, for trying a build that is
 * not on npm: an exact version, or the path of a packed `voltis` file,
 * which the app then installs from that file.
 */
export class VoltisDependency
{
    private static readonly OWN_VERSION_PATTERN: RegExp = /^(\d+)\.(\d+)\.\d+/u;

    private static readonly EXACT_VERSION_PATTERN: RegExp = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u;

    /** The range of `creatorVersion`'s minor, from its first patch release. */
    public static rangeForCreatorVersion(creatorVersion: string): string
    {
        const versionParts = VoltisDependency.OWN_VERSION_PATTERN.exec(creatorVersion);

        if (versionParts === null)
        {
            throw new Error(`create-voltis's own version, '${creatorVersion}', does not start with a major, a minor and a patch number.`);
        }

        // TODO: before the first stable release (1.0.0), decide whether a new app takes the
        // framework's minor releases as well (`^`). Below 1.0.0 a minor release can break an
        // app, so only patch releases are taken (`~`); from 1.0.0 a minor release should not.
        return `~${versionParts[1]}.${versionParts[2]}.0`;
    }

    /**
     * The entry `--voltis` asks for: the version it names, or `file:` and
     * the absolute path of the file it names, read from `workingDirectory`.
     */
    public static fromOption(optionValue: string, workingDirectory: string): Reading<string>
    {
        if (VoltisDependency.EXACT_VERSION_PATTERN.test(optionValue))
        {
            return { outcome: "accepted", value: optionValue };
        }

        const packedFilePath = resolvePath(workingDirectory, optionValue);

        if (statSync(packedFilePath, { throwIfNoEntry: false })?.isFile() === true)
        {
            return { outcome: "accepted", value: `file:${packedFilePath}` };
        }

        return {
            outcome: "refused",
            reason: `--voltis names neither a version, such as 0.1.2, nor a file that exists: '${optionValue}'.`,
        };
    }
}
