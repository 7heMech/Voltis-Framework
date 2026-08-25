import { describe, expect, test } from "bun:test";

import { TlsVerifyGapDetector } from "@voltis/modules/Database/Internal/TlsVerifyGapDetector";
import type { DatabaseConfigShape } from "@voltis/modules/Database/Config/DatabaseConfig";

/**
 * VOLT-448 advisory logic — pure, so the whole decision is pinned
 * without a Linux host: the platform gate, the per-side merge, which
 * modes count as "promising verification", and the composed warning.
 * The class (and these cases) are deleted together with the live
 * tripwire fork when a Bun release closes the runtime gap.
 */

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

describe("TlsVerifyGapDetector", () => {
    describe("the platform gate", () => {
        test("only linux is affected — the runtime gap is Bun-on-Linux specific", () => {
            expect(TlsVerifyGapDetector.affectsPlatform("linux")).toBe(true);
            expect(TlsVerifyGapDetector.affectsPlatform("darwin")).toBe(false);
            expect(TlsVerifyGapDetector.affectsPlatform("win32")).toBe(false);
        });

        test("composeWarning is null on an enforcing platform even with verify-full configured", () => {
            const warning = TlsVerifyGapDetector.composeWarning(
                configWithSsl({ ssl: { mode: "verify-full" } }),
                "darwin"
            );

            expect(warning).toBe(null);
        });
    });

    describe("which sides promise verification", () => {
        test("verify-full and verify-ca count; require without a ca and plaintext do not", () => {
            expect(TlsVerifyGapDetector.detectVerifyModeSides(configWithSsl({ ssl: { mode: "verify-full" } })))
                .toEqual(["'primary' (write)"]);
            expect(TlsVerifyGapDetector.detectVerifyModeSides(configWithSsl({ ssl: { mode: "verify-ca" } })))
                .toEqual(["'primary' (write)"]);
            expect(TlsVerifyGapDetector.detectVerifyModeSides(configWithSsl({ ssl: { mode: "require" } })))
                .toEqual([]);
            expect(TlsVerifyGapDetector.detectVerifyModeSides(configWithSsl({ ssl: false })))
                .toEqual([]);
            expect(TlsVerifyGapDetector.detectVerifyModeSides(configWithSsl({})))
                .toEqual([]);
        });

        test("require WITH a ca counts — the mapper upgrades it to chain verification, so the gap downgrades it too", () => {
            const affectedSides = TlsVerifyGapDetector.detectVerifyModeSides(
                configWithSsl({ ssl: { mode: "require", ca: { pem: "ANCHOR" } } })
            );

            expect(affectedSides).toEqual(["'primary' (write)"]);
        });

        test("a split entry is judged per MERGED side — a read-side ssl block replaces the entry's whole block", () => {
            // The entry promises verify-full; the read side deliberately
            // downgrades to bare require. Only the write side is
            // affected — the promise is judged exactly where the TLS
            // mapper will read it.
            const affectedSides = TlsVerifyGapDetector.detectVerifyModeSides(configWithSsl({
                ssl: { mode: "verify-full" },
                read: { host: "replica.internal", ssl: { mode: "require" } },
            }));

            expect(affectedSides).toEqual(["'primary' (write)"]);
        });

        test("a read side INHERITING the entry's verify mode is affected on both sides", () => {
            const affectedSides = TlsVerifyGapDetector.detectVerifyModeSides(configWithSsl({
                ssl: { mode: "verify-ca" },
                read: { host: "replica.internal" },
            }));

            expect(affectedSides).toEqual(["'primary' (write)", "'primary' (read)"]);
        });
    });

    describe("the composed warning", () => {
        test("names every affected side, the upstream issue, and the honest downgrade — encrypted but behaving as require", () => {
            const warning = TlsVerifyGapDetector.composeWarning(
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

        test("null when nothing configured promises verification — plaintext and bare require apps boot without the advisory", () => {
            expect(TlsVerifyGapDetector.composeWarning(configWithSsl({ ssl: { mode: "require" } }), "linux"))
                .toBe(null);
            expect(TlsVerifyGapDetector.composeWarning(configWithSsl({}), "linux")).toBe(null);
        });
    });
});
