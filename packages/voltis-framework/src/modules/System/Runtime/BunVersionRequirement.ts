import packageDefinition from "../../../../package.json" with { type: "json" };

import { log } from "#voltis/modules/Logging/Helpers/log";
import { BunVersionSupport } from "#voltis/modules/System/Enums/BunVersionSupport";
import { UnsupportedBunVersionError } from "#voltis/modules/System/Runtime/UnsupportedBunVersionError";

/**
 * The range of Bun versions a release of the framework supports, and what
 * the application does when it starts on a Bun outside it.
 *
 * The range is the one the framework's `package.json` declares in
 * `engines.bun`, written `>=<first supported> <<first untested>`, such as
 * `>=1.4.5 <1.5.0`. Its first version is the Bun the framework's own
 * suites run on, and its end is the next Bun release line, which may
 * change behaviour the framework relies on.
 */
export class BunVersionRequirement
{
    public static readonly displayName: string = "BunVersionRequirement";

    private static readonly RANGE_PATTERN: RegExp = /^>=(\d+\.\d+\.\d+) <(\d+\.\d+\.\d+)$/;

    public readonly supportedRange: string;

    private readonly firstSupportedVersion: string;
    private readonly firstUntestedVersion: string;

    public constructor(supportedRange: string)
    {
        const rangeParts = BunVersionRequirement.RANGE_PATTERN.exec(supportedRange);
        const firstSupportedVersion = rangeParts?.[1];
        const firstUntestedVersion = rangeParts?.[2];

        if (firstSupportedVersion === undefined || firstUntestedVersion === undefined)
        {
            throw new Error(
                `The supported Bun range '${supportedRange}' is not written as '>=<version> <<version>', ` +
                "such as '>=1.4.5 <1.5.0'."
            );
        }

        this.supportedRange = supportedRange;
        this.firstSupportedVersion = firstSupportedVersion;
        this.firstUntestedVersion = firstUntestedVersion;
    }

    /** The requirement the framework's own `package.json` declares in `engines.bun`. */
    public static ofFramework(): BunVersionRequirement
    {
        return new BunVersionRequirement(packageDefinition.engines.bun);
    }

    public supportOf(bunVersion: string): BunVersionSupport
    {
        if (Bun.semver.order(bunVersion, this.firstSupportedVersion) < 0)
        {
            return BunVersionSupport.BelowMinimum;
        }

        if (Bun.semver.order(bunVersion, this.firstUntestedVersion) >= 0)
        {
            return BunVersionSupport.AboveTested;
        }

        return BunVersionSupport.Supported;
    }

    /**
     * Applies the requirement to the Bun the application is starting on:
     * a version older than the range throws `UnsupportedBunVersionError`,
     * and a version at or past the range's end logs a warning and lets
     * the application start, so a newer Bun can be tried before a
     * release of the framework supports it.
     */
    public enforceOn(bunVersion: string): void
    {
        const support = this.supportOf(bunVersion);

        if (support === BunVersionSupport.BelowMinimum)
        {
            throw new UnsupportedBunVersionError(bunVersion, this.supportedRange);
        }

        if (support === BunVersionSupport.AboveTested)
        {
            log().channel("Application").warn(
                `Bun ${bunVersion} is newer than the versions this version of Voltis was tested on ` +
                `(Bun ${this.supportedRange}). The application is starting anyway. If something misbehaves, ` +
                "check it on a Bun version in that range first."
            );
        }
    }
}
