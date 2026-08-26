import { describe, expect, test } from "bun:test";

import { PostgresDriver } from "@voltis/modules/Database/Drivers/Postgres/PostgresDriver";
import { TlsVerifyGapDetector } from "@voltis/modules/Database/Internal/TlsVerifyGapDetector";
import type { DatabaseConfigShape } from "@voltis/modules/Database/Config/DatabaseConfig";

/**
 * VOLT-448 advisory logic — pure, so the whole decision is pinned
 * without a Linux host: the platform gate, the per-side resolution
 * (the driver's own `resolveTarget` answer, so URL-selected modes are
 * seen like ssl blocks), which modes count as "promising
 * verification", and the composed warning. The class (and these
 * cases) are deleted together with the live tripwire fork when a Bun
 * release closes the runtime gap.
 */

const driver = new PostgresDriver();

function configWithSsl(
    entryPatch: Partial<DatabaseConfigShape["connections"][string]>
): DatabaseConfigShape
{
    return {
        default: "primary",
        bootCheck: "off",
        connections: {
            primary: {
                driver: "postgres",
                host: "primary.internal",
                database: "app_db",
                username: "app_user",
                ...entryPatch,
            },
        },
    };
}

function detectAffectedSides(databaseConfig: DatabaseConfigShape): readonly string[]
{
    return TlsVerifyGapDetector.detectVerifyModeSides(databaseConfig, driver, "test-app");
}

function composeWarningOn(
    databaseConfig: DatabaseConfigShape,
    platform: string
): { readonly message: string; readonly context: Record<string, string> } | null
{
    return TlsVerifyGapDetector.composeWarning(databaseConfig, driver, "test-app", platform);
}

describe("TlsVerifyGapDetector", () => {
    describe("the platform gate", () => {
        test("only linux is affected — the runtime gap is Bun-on-Linux specific", () => {
            expect(TlsVerifyGapDetector.affectsPlatform("linux")).toBe(true);
            expect(TlsVerifyGapDetector.affectsPlatform("darwin")).toBe(false);
            expect(TlsVerifyGapDetector.affectsPlatform("win32")).toBe(false);
        });

        test("composeWarning is null on an enforcing platform even with verify-full configured", () => {
            const warning = composeWarningOn(configWithSsl({ ssl: { mode: "verify-full" } }), "darwin");

            expect(warning).toBe(null);
        });
    });

    describe("which sides promise verification", () => {
        test("verify-full and verify-ca count; require without a ca and plaintext do not", () => {
            expect(detectAffectedSides(configWithSsl({ ssl: { mode: "verify-full" } })))
                .toEqual(["'primary' (write)"]);
            expect(detectAffectedSides(configWithSsl({ ssl: { mode: "verify-ca" } })))
                .toEqual(["'primary' (write)"]);
            expect(detectAffectedSides(configWithSsl({ ssl: { mode: "require" } })))
                .toEqual([]);
            expect(detectAffectedSides(configWithSsl({ ssl: false })))
                .toEqual([]);
            expect(detectAffectedSides(configWithSsl({})))
                .toEqual([]);
        });

        test("require WITH a ca counts — the mapper upgrades it to chain verification, so the gap downgrades it too", () => {
            const affectedSides = detectAffectedSides(
                configWithSsl({ ssl: { mode: "require", ca: { pem: "ANCHOR" } } })
            );

            expect(affectedSides).toEqual(["'primary' (write)"]);
        });

        test("a split entry is judged per MERGED side — a read-side ssl block replaces the entry's whole block", () => {
            // The entry promises verify-full; the read side deliberately
            // downgrades to bare require. Only the write side is
            // affected — the promise is judged exactly where the TLS
            // mapper will read it.
            const affectedSides = detectAffectedSides(configWithSsl({
                ssl: { mode: "verify-full" },
                read: { host: "replica.internal", ssl: { mode: "require" } },
            }));

            expect(affectedSides).toEqual(["'primary' (write)"]);
        });

        test("a read side INHERITING the entry's verify mode is affected on both sides", () => {
            const affectedSides = detectAffectedSides(configWithSsl({
                ssl: { mode: "verify-ca" },
                read: { host: "replica.internal" },
            }));

            expect(affectedSides).toEqual(["'primary' (write)", "'primary' (read)"]);
        });
    });

    describe("verification promised through a connection URL", () => {
        test("a URL-selected verify mode counts — the managed-Postgres default shape is seen like any ssl block", () => {
            // Regression: the scan once read only the merged `ssl`
            // block, so a verify mode selected by `?sslmode` — the
            // documented default shape: DB_URL pasted from a provider,
            // DB_SSL_* untouched, the `ssl` key absent — was invisible,
            // and the one configuration most operators run got no
            // advisory on the one platform the gap applies to. The
            // promise is judged on the RESOLVED target now.
            expect(detectAffectedSides(
                configWithSsl({ url: "postgres://app_user@db.internal/app_db?sslmode=verify-full" })
            )).toEqual(["'primary' (write)"]);
            expect(detectAffectedSides(
                configWithSsl({ url: "postgres://app_user@db.internal/app_db?sslmode=verify-ca" })
            )).toEqual(["'primary' (write)"]);
        });

        test("a URL selecting require, disable, or nothing promises no verification", () => {
            expect(detectAffectedSides(
                configWithSsl({ url: "postgres://app_user@db.internal/app_db?sslmode=require" })
            )).toEqual([]);
            expect(detectAffectedSides(
                configWithSsl({ url: "postgres://app_user@db.internal/app_db?sslmode=disable" })
            )).toEqual([]);
            expect(detectAffectedSides(
                configWithSsl({ url: "postgres://app_user@db.internal/app_db" })
            )).toEqual([]);
        });

        test("an explicit ssl value beside the URL is judged under the driver's own precedence — the block wins both ways", () => {
            // Explicit off defeats the URL's verify-full: nothing
            // promises verification, so nothing is warned about.
            expect(detectAffectedSides(configWithSsl({
                url: "postgres://app_user@db.internal/app_db?sslmode=verify-full",
                ssl: false,
            }))).toEqual([]);

            // And a verifying block beside a bare-require URL still
            // promises — the block is what the session will use.
            expect(detectAffectedSides(configWithSsl({
                url: "postgres://app_user@db.internal/app_db?sslmode=require",
                ssl: { mode: "verify-full" },
            }))).toEqual(["'primary' (write)"]);
        });

        test("a URL-selected verify mode inherited by a split entry affects both sides", () => {
            const affectedSides = detectAffectedSides(configWithSsl({
                url: "postgres://app_user@db.internal/app_db?sslmode=verify-full",
                read: { pool: { max: 5 } },
            }));

            expect(affectedSides).toEqual(["'primary' (write)", "'primary' (read)"]);
        });
    });

    describe("the composed warning", () => {
        test("names every affected side, the upstream issue, and the honest downgrade — encrypted but behaving as require", () => {
            const warning = composeWarningOn(
                configWithSsl({ ssl: { mode: "verify-full" }, read: { host: "replica.internal" } }),
                "linux"
            );

            expect(warning).not.toBe(null);
            expect(warning?.message).toContain("NOT enforced by this runtime");
            expect(warning?.message).toContain("https://github.com/oven-sh/bun/issues/33846");
            expect(warning?.message).toContain("'primary' (write), 'primary' (read)");
            expect(warning?.message).toContain("behaves as 'require'");
            expect(warning?.context).toEqual({ affected: "'primary' (write), 'primary' (read)" });
        });

        test("a URL-selected verify-full composes the warning end to end on linux", () => {
            const warning = composeWarningOn(
                configWithSsl({ url: "postgres://app_user@db.internal/app_db?sslmode=verify-full" }),
                "linux"
            );

            expect(warning).not.toBe(null);
            expect(warning?.message).toContain("'primary' (write)");
        });

        test("null when nothing configured promises verification — plaintext and bare require apps boot without the advisory", () => {
            expect(composeWarningOn(configWithSsl({ ssl: { mode: "require" } }), "linux"))
                .toBe(null);
            expect(composeWarningOn(configWithSsl({}), "linux")).toBe(null);
        });
    });
});
