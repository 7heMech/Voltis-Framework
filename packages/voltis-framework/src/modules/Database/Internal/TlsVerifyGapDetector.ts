import { ConnectionSideConfigMerger } from "@voltis/modules/Database/Internal/ConnectionSideConfigMerger";
import { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import { SslMode } from "@voltis/modules/Database/Types/SslMode";
import type { DatabaseConfigShape } from "@voltis/modules/Database/Config/DatabaseConfig";

/**
 * VOLT-448 advisory. Bun (≤ 1.3.14) on Linux does not enforce TLS
 * certificate verification on the socket upgrade Postgres TLS rides,
 * so a configured verify mode behaves as `require` there: the options
 * are built correctly, the runtime just does not honour the
 * verification half. The one setting whose entire purpose is defeating
 * an active attacker must not degrade silently, so boot composes a
 * `Database`-channel warning naming every affected side — the gap
 * lands where operators are already reading, not only in a docs
 * paragraph. Upstream: https://github.com/oven-sh/bun/issues/33846
 *
 * DELETE this class (and its boot wiring) together with the live
 * tripwire fork in `tests/Live/PostgresDriverSession.test.ts` when a
 * Bun upgrade makes that fork FAIL (a verifying runtime): both exist
 * only while the runtime gap does. Never widen either to keep them
 * passing.
 */
export class TlsVerifyGapDetector
{
    /**
     * The boot warning for this config on this platform — `null` when
     * the platform enforces verification, or nothing configured
     * promises it. Pure, so the whole decision (platform gate, per-side
     * merge, mode filter, message) is pinnable without a Linux host.
     */
    public static composeWarning(
        databaseConfig: DatabaseConfigShape,
        platform: string
    ): { readonly message: string; readonly context: Record<string, string> } | null
    {
        if (TlsVerifyGapDetector.affectsPlatform(platform) === false)
        {
            return null;
        }

        const affectedSideLabels = TlsVerifyGapDetector.detectVerifyModeSides(databaseConfig);

        if (affectedSideLabels.length === 0)
        {
            return null;
        }

        return {
            message:
                "TLS certificate verification is configured but NOT enforced by this runtime: Bun on " +
                "Linux does not verify certificates on the socket upgrade Postgres TLS uses " +
                "(https://github.com/oven-sh/bun/issues/33846). Affected: " +
                `${affectedSideLabels.join(", ")} — until a Bun release fixes this, these connections ` +
                "are encrypted but their verify mode behaves as 'require' (unverified).",
            context: { affected: affectedSideLabels.join(", ") },
        };
    }

    /** Platforms where the runtime gap applies. */
    public static affectsPlatform(platform: string): boolean
    {
        return platform === "linux";
    }

    /**
     * Labels (`'name' (side)`) of every configured side whose MERGED
     * ssl promises certificate verification: `verify-ca`,
     * `verify-full`, and `require` with a `ca` (which the TLS mapper
     * upgrades to chain verification, matching libpq). Merged, because
     * a side's `ssl` block replaces the entry's whole block — the
     * promise is judged exactly where the mapper will read it.
     */
    public static detectVerifyModeSides(databaseConfig: DatabaseConfigShape): readonly string[]
    {
        const affectedSideLabels: string[] = [];

        for (const [connectionName, entry] of Object.entries(databaseConfig.connections))
        {
            const declaredSides = entry.read === undefined
                ? [ConnectionSide.Write]
                : [ConnectionSide.Write, ConnectionSide.Read];

            for (const side of declaredSides)
            {
                const mergedSsl = ConnectionSideConfigMerger.mergeForSide(entry, side).ssl;

                if (mergedSsl === undefined || mergedSsl === false)
                {
                    continue;
                }

                const promisesVerification =
                    mergedSsl.mode === SslMode.VerifyCa
                    || mergedSsl.mode === SslMode.VerifyFull
                    || (mergedSsl.mode === SslMode.Require && mergedSsl.ca !== undefined);

                if (promisesVerification)
                {
                    affectedSideLabels.push(`'${connectionName}' (${side})`);
                }
            }
        }

        return affectedSideLabels;
    }
}
