import { ConnectionSideConfigMerger } from "@voltis/modules/Database/Internal/ConnectionSideConfigMerger";
import { SslMode } from "@voltis/modules/Database/Types/SslMode";
import type { DatabaseConfigShape } from "@voltis/modules/Database/Config/DatabaseConfig";
import type { DatabaseDriver } from "@voltis/modules/Database/Drivers/DatabaseDriver";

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
 * The promise is judged on the RESOLVED target — the same
 * `driver.resolveTarget(...)` answer the session will connect with —
 * so a verify mode arriving from an `ssl` block and one selected by a
 * connection URL's `?sslmode` (the managed-Postgres default shape:
 * `DB_URL` pasted, `DB_SSL_*` untouched) are seen identically, and
 * the advisory can never drift from real connection behaviour.
 * Resolution here cannot throw: the detector runs from `boot()`,
 * after `DatabaseConfigValidator` has already dry-run the identical
 * per-side resolution in `register()`.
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
     * promises it. Pure over its inputs (target resolution is
     * socket-free), so the whole decision — platform gate, per-side
     * resolution, mode filter, message — is pinnable without a Linux
     * host.
     */
    public static composeWarning(
        databaseConfig: DatabaseConfigShape,
        driver: DatabaseDriver,
        fallbackApplicationName: string,
        platform: string
    ): { readonly message: string; readonly context: Record<string, string> } | null
    {
        if (TlsVerifyGapDetector.affectsPlatform(platform) === false)
        {
            return null;
        }

        const affectedSideLabels = TlsVerifyGapDetector.detectVerifyModeSides(
            databaseConfig,
            driver,
            fallbackApplicationName
        );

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

    /**
     * Platforms where the runtime gap applies. Deliberately Linux
     * only: macOS enforces verification (the live tripwire forks pin
     * exactly that split), so warning there would be false.
     */
    public static affectsPlatform(platform: string): boolean
    {
        return platform === "linux";
    }

    /**
     * Labels (`'name' (side)`) of every configured side whose RESOLVED
     * TLS promises certificate verification: `verify-ca`,
     * `verify-full`, and `require` with a `ca` (which the TLS mapper
     * upgrades to chain verification, matching libpq). Resolved via
     * the driver — the merged side's `ssl` and its URL's `?sslmode`
     * combine under the driver's own precedence — so the promise is
     * judged exactly as the session will make it.
     */
    public static detectVerifyModeSides(
        databaseConfig: DatabaseConfigShape,
        driver: DatabaseDriver,
        fallbackApplicationName: string
    ): readonly string[]
    {
        const affectedSideLabels: string[] = [];

        for (const [connectionName, entry] of Object.entries(databaseConfig.connections))
        {
            for (const side of ConnectionSideConfigMerger.configuredSides(entry))
            {
                const resolvedSsl = driver.resolveTarget({
                    connectionName,
                    side,
                    configuration: ConnectionSideConfigMerger.mergeForSide(entry, side),
                    fallbackApplicationName,
                }).ssl;

                if (resolvedSsl === null)
                {
                    continue;
                }

                const promisesVerification =
                    resolvedSsl.mode === SslMode.VerifyCa
                    || resolvedSsl.mode === SslMode.VerifyFull
                    || (resolvedSsl.mode === SslMode.Require && resolvedSsl.ca !== undefined);

                if (promisesVerification)
                {
                    affectedSideLabels.push(`'${connectionName}' (${side})`);
                }
            }
        }

        return affectedSideLabels;
    }
}
