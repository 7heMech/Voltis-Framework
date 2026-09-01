import { describe, expect, test } from "bun:test";

import { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import { ConnectionSideConfigMerger } from "@voltis/modules/Database/Internal/ConnectionSideConfigMerger";
import type { DatabaseConnectionConfig } from "@voltis/modules/Database/Config/DatabaseConfig";

const BASE_ENTRY: DatabaseConnectionConfig = {
    driver: "postgres",
    host: "primary.internal",
    port: 6543,
    database: "app_db",
    username: "app_user",
    password: "app_pass",
};

describe("ConnectionSideConfigMerger", () => {
    describe("POOL_DEFAULTS", () => {
        test("the framework pool defaults are pinned — every omitted setting resolves to exactly these numbers", () => {
            expect(ConnectionSideConfigMerger.POOL_DEFAULTS).toEqual({
                min: 0,
                max: 10,
                acquireTimeoutMs: 10_000,
                idleTimeoutSeconds: 60,
                maxLifetimeSeconds: 1_800,
                validatePingAfterIdleSeconds: 60,
                resetSessionOnRelease: "auto",
            });
        });
    });

    describe("configuredSides", () => {
        test("an entry with no split owns exactly the write side", () => {
            expect(ConnectionSideConfigMerger.configuredSides(BASE_ENTRY)).toEqual([ConnectionSide.Write]);
        });

        test("declaring a read side adds it after write — a write-only override changes nothing", () => {
            expect(ConnectionSideConfigMerger.configuredSides({ ...BASE_ENTRY, read: { host: "replica" } }))
                .toEqual([ConnectionSide.Write, ConnectionSide.Read]);
            expect(ConnectionSideConfigMerger.configuredSides({ ...BASE_ENTRY, write: { port: 5433 } }))
                .toEqual([ConnectionSide.Write]);
        });
    });

    describe("mergeForSide — field-for-field overrides", () => {
        test("with no side overrides the entry's base fields ARE the side", () => {
            const merged = ConnectionSideConfigMerger.mergeForSide(BASE_ENTRY, ConnectionSide.Write);

            expect(merged.host).toBe("primary.internal");
            expect(merged.port).toBe(6543);
            expect(merged.database).toBe("app_db");
            expect(merged.username).toBe("app_user");
            expect(merged.password).toBe("app_pass");
        });

        test("a side override replaces exactly the fields it sets and inherits the rest", () => {
            const entry: DatabaseConnectionConfig = {
                ...BASE_ENTRY,
                read: { host: "replica.internal", applicationName: "reporting" },
            };

            const readSide = ConnectionSideConfigMerger.mergeForSide(entry, ConnectionSide.Read);

            expect(readSide.host).toBe("replica.internal");
            expect(readSide.applicationName).toBe("reporting");
            expect(readSide.port).toBe(6543);
            expect(readSide.database).toBe("app_db");
            expect(readSide.username).toBe("app_user");
        });

        test("an override key EXPLICITLY set to undefined does not clobber the base value", () => {
            // A plain spread would overwrite `password` with
            // undefined; the merge drops undefined values so absence
            // in an override always means inherit, never erase.
            const entry: DatabaseConnectionConfig = {
                ...BASE_ENTRY,
                // @ts-expect-error — exactOptionalPropertyTypes bans an explicit undefined,
                // but a plain-JavaScript config can still smuggle one in at runtime; that
                // smuggle is the exact clobbering hazard under test.
                write: { password: undefined, host: "write.internal" },
            };

            const writeSide = ConnectionSideConfigMerger.mergeForSide(entry, ConnectionSide.Write);

            expect(writeSide.password).toBe("app_pass");
            expect(writeSide.host).toBe("write.internal");
        });

        test("null overrides ARE values and do clobber — null means 'no password', not 'unset'", () => {
            const entry: DatabaseConnectionConfig = {
                ...BASE_ENTRY,
                write: { password: null },
            };

            expect(ConnectionSideConfigMerger.mergeForSide(entry, ConnectionSide.Write).password).toBe(null);
        });

        test("the write side never sees read overrides, and vice versa", () => {
            const entry: DatabaseConnectionConfig = {
                ...BASE_ENTRY,
                read: { host: "replica.internal" },
                write: { host: "write.internal" },
            };

            expect(ConnectionSideConfigMerger.mergeForSide(entry, ConnectionSide.Write).host).toBe("write.internal");
            expect(ConnectionSideConfigMerger.mergeForSide(entry, ConnectionSide.Read).host).toBe("replica.internal");
        });
    });

    describe("pool layering — defaults, then entry, then side, per setting", () => {
        test("resolvePoolConfig layers each setting independently", () => {
            const entry: DatabaseConnectionConfig = {
                ...BASE_ENTRY,
                pool: { min: 2, max: 8 },
                read: { pool: { max: 3 } },
            };

            expect(ConnectionSideConfigMerger.resolvePoolConfig(entry, ConnectionSide.Read)).toEqual({
                min: 2,
                max: 3,
                acquireTimeoutMs: 10_000,
                idleTimeoutSeconds: 60,
                maxLifetimeSeconds: 1_800,
                validatePingAfterIdleSeconds: 60,
                resetSessionOnRelease: "auto",
            });
            expect(ConnectionSideConfigMerger.resolvePoolConfig(entry, ConnectionSide.Write)).toEqual({
                min: 2,
                max: 8,
                acquireTimeoutMs: 10_000,
                idleTimeoutSeconds: 60,
                maxLifetimeSeconds: 1_800,
                validatePingAfterIdleSeconds: 60,
                resetSessionOnRelease: "auto",
            });
        });

        test("with nothing configured, a side runs on exactly the framework defaults", () => {
            expect(ConnectionSideConfigMerger.resolvePoolConfig(BASE_ENTRY, ConnectionSide.Write))
                .toEqual(ConnectionSideConfigMerger.POOL_DEFAULTS);
        });

        test("a pool setting explicitly set to undefined inherits instead of clobbering", () => {
            const entry: DatabaseConnectionConfig = {
                ...BASE_ENTRY,
                pool: { min: 2 },
                // @ts-expect-error — exactOptionalPropertyTypes bans an explicit undefined,
                // but a plain-JavaScript config can still smuggle one in at runtime; the
                // setting merge must inherit rather than clobber when it happens.
                read: { pool: { min: undefined, max: 4 } },
            };

            const readPool = ConnectionSideConfigMerger.resolvePoolConfig(entry, ConnectionSide.Read);

            expect(readPool.min).toBe(2);
            expect(readPool.max).toBe(4);
        });
    });

    describe("read replica hosts — one random pick per call", () => {
        test("repeated merges see EVERY replica — the pick is fresh per call, never cached", () => {
            const entry: DatabaseConnectionConfig = {
                ...BASE_ENTRY,
                read: { hosts: ["replica-one.internal", "replica-two.internal"] },
            };

            const observedHosts = new Set<string>();

            // 64 draws over two hosts: the chance of missing one by
            // luck is 2^-63 — a failure here means the pick is cached
            // or biased, not unlucky.
            for (let drawIndex = 0; drawIndex < 64; drawIndex += 1)
            {
                observedHosts.add(String(ConnectionSideConfigMerger.mergeForSide(entry, ConnectionSide.Read).host));
            }

            expect(observedHosts).toEqual(new Set(["replica-one.internal", "replica-two.internal"]));
        });

        test("a single-host list always picks that host", () => {
            const entry: DatabaseConnectionConfig = {
                ...BASE_ENTRY,
                read: { hosts: ["only-replica.internal"] },
            };

            for (let drawIndex = 0; drawIndex < 8; drawIndex += 1)
            {
                expect(ConnectionSideConfigMerger.mergeForSide(entry, ConnectionSide.Read).host)
                    .toBe("only-replica.internal");
            }
        });

        test("the write side never picks from replica hosts — it keeps the base host", () => {
            const entry: DatabaseConnectionConfig = {
                ...BASE_ENTRY,
                read: { hosts: ["replica-one.internal", "replica-two.internal"] },
            };

            expect(ConnectionSideConfigMerger.mergeForSide(entry, ConnectionSide.Write).host)
                .toBe("primary.internal");
        });

        test("a picked replica beats the base host, and the hosts list itself never reaches the merged target", () => {
            const entry: DatabaseConnectionConfig = {
                ...BASE_ENTRY,
                read: { hosts: ["replica-one.internal"] },
            };

            const readSide = ConnectionSideConfigMerger.mergeForSide(entry, ConnectionSide.Read);

            expect(readSide.host).toBe("replica-one.internal");
            // Targets are driver-plain: the replica fan-out is decided
            // HERE, so the list must not leak downstream.
            expect("hosts" in readSide).toBe(false);
        });
    });
});
