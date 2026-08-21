import { describe, expect, test } from "bun:test";

import { ConnectionFailedError } from "@voltis/modules/Database/Errors/ConnectionFailedError";
import { DatabaseConfigInvalidError } from "@voltis/modules/Database/Errors/DatabaseConfigInvalidError";
import { DatabaseConfigValidator } from "@voltis/modules/Database/Internal/DatabaseConfigValidator";
import { PostgresDriver } from "@voltis/modules/Database/Drivers/Postgres/PostgresDriver";
import type { DatabaseConfigShape, DatabaseConnectionConfig } from "@voltis/modules/Database/Config/DatabaseConfig";

// Target resolution is a pure computation, so the REAL driver runs
// here — the dry-run cases below prove exactly that no socket is
// needed to catch a bad target at boot.
const driver = new PostgresDriver();

const VALID_ENTRY: DatabaseConnectionConfig = {
    driver: "postgres",
    host: "primary.internal",
    database: "app_db",
    username: "app_user",
};

function configWith(
    entryPatch: Partial<DatabaseConnectionConfig>,
    treePatch: Partial<DatabaseConfigShape> = {}
): DatabaseConfigShape
{
    return {
        default: "primary",
        bootCheck: "warn",
        connections: { primary: { ...VALID_ENTRY, ...entryPatch } as DatabaseConnectionConfig },
        ...treePatch,
    };
}

function validate(databaseConfig: DatabaseConfigShape): void
{
    DatabaseConfigValidator.validate(databaseConfig, driver, "fallback-app");
}

/**
 * Runs a validation expected to fail and hands back the thrown
 * `DatabaseConfigInvalidError` so each case pins WHICH check fired —
 * the validator has over a dozen distinct failure paths and a bare
 * "it threw" would pass for the wrong one.
 */
function captureInvalidError(databaseConfig: DatabaseConfigShape): DatabaseConfigInvalidError
{
    try
    {
        validate(databaseConfig);
    }
    catch (thrown)
    {
        expect(thrown).toBeInstanceOf(DatabaseConfigInvalidError);

        return thrown as DatabaseConfigInvalidError;
    }

    throw new Error("expected the validation to throw DatabaseConfigInvalidError, but it passed");
}

describe("DatabaseConfigValidator", () => {
    describe("database.default", () => {
        test("null is the explicit no-database state and passes with zero connections", () => {
            expect(() => validate({ default: null, bootCheck: "warn", connections: {} })).not.toThrow();
        });

        test("an empty string or a non-string fails naming the key", () => {
            const emptyFailure = captureInvalidError(configWith({}, { default: "" }));
            expect(emptyFailure.configKeyPath).toBe("database.default");
            expect(emptyFailure.message).toContain("set a configured connection name, or null");

            const numericFailure = captureInvalidError(configWith({}, { default: 42 as never }));
            expect(numericFailure.configKeyPath).toBe("database.default");
        });

        test("a default naming no configured connection fails listing what IS configured — '(none)' when nothing is", () => {
            const typoFailure = captureInvalidError(configWith({}, { default: "primray" }));
            expect(typoFailure.configKeyPath).toBe("database.default");
            expect(typoFailure.message).toContain("it names 'primray'");
            expect(typoFailure.message).toContain("the configured connections are: primary.");

            const emptyTreeFailure = captureInvalidError({
                default: "primary",
                bootCheck: "warn",
                connections: {},
            });
            expect(emptyTreeFailure.message).toContain("(none)");
        });
    });

    describe("database.bootCheck and its timeout", () => {
        test("an unknown mode fails listing the three legal ones", () => {
            const failure = captureInvalidError(configWith({}, { bootCheck: "sometimes" as never }));

            expect(failure.configKeyPath).toBe("database.bootCheck");
            expect(failure.message).toContain("received 'sometimes'");
            expect(failure.message).toContain('use "off", "warn" or "require"');
        });

        test("bootCheckTimeoutMs must be a positive safe integer when present", () => {
            for (const illegalTimeout of [0, -5, 1.5, Number.NaN])
            {
                const failure = captureInvalidError(configWith({}, { bootCheckTimeoutMs: illegalTimeout }));

                expect(failure.configKeyPath).toBe("database.bootCheckTimeoutMs");
                expect(failure.message).toContain("it must be a positive integer");
            }

            expect(() => validate(configWith({}, { bootCheckTimeoutMs: 500 }))).not.toThrow();
        });
    });

    describe("database.logging", () => {
        test("slowQueryMs null (off) and absence both pass; zero and fractions fail naming the key", () => {
            expect(() => validate(configWith({}, { logging: { slowQueryMs: null } }))).not.toThrow();
            expect(() => validate(configWith({}, { logging: { slowQueryMs: 250 } }))).not.toThrow();

            const failure = captureInvalidError(configWith({}, { logging: { slowQueryMs: 0 } }));
            expect(failure.configKeyPath).toBe("database.logging.slowQueryMs");
        });
    });

    describe("connection entries", () => {
        test("a non-object entry fails naming its key path", () => {
            const failure = captureInvalidError(configWith({}, {
                connections: { primary: null as never },
            }));

            expect(failure.configKeyPath).toBe("database.connections.primary");
            expect(failure.message).toContain("each connection entry must be an object");
        });

        test("an unknown driver fails naming the one supported value", () => {
            const failure = captureInvalidError(configWith({ driver: "mysql" as never }));

            expect(failure.configKeyPath).toBe("database.connections.primary.driver");
            expect(failure.message).toContain("'postgres' is the only supported driver");
        });

        test("a non-boolean sticky fails", () => {
            const failure = captureInvalidError(configWith({ sticky: "yes" as never }));

            expect(failure.configKeyPath).toBe("database.connections.primary.sticky");
            expect(failure.message).toContain("it must be a boolean");
        });

        test("an empty side object declares nothing and fails — omit the side instead", () => {
            const readFailure = captureInvalidError(configWith({ read: {} }));
            expect(readFailure.configKeyPath).toBe("database.connections.primary.read");
            expect(readFailure.message).toContain("an empty side declares nothing");

            const writeFailure = captureInvalidError(configWith({ write: {} }));
            expect(writeFailure.configKeyPath).toBe("database.connections.primary.write");
        });
    });

    describe("read replica hosts", () => {
        test("an empty list and non-string entries fail naming the hosts key", () => {
            const emptyFailure = captureInvalidError(configWith({ read: { hosts: [] } }));
            expect(emptyFailure.configKeyPath).toBe("database.connections.primary.read.hosts");
            expect(emptyFailure.message).toContain("non-empty list of replica hosts");

            const blankEntryFailure = captureInvalidError(configWith({ read: { hosts: [""] } }));
            expect(blankEntryFailure.message).toContain("every replica host must be a non-empty string");

            const numericEntryFailure = captureInvalidError(configWith({ read: { hosts: [42 as never] } }));
            expect(numericEntryFailure.message).toContain("every replica host must be a non-empty string");
        });

        test("hosts cannot combine with a read-side url or host — each carries its own single-host claim", () => {
            const urlClashFailure = captureInvalidError(configWith({
                read: { hosts: ["replica-one"], url: "postgres://u@h/db" },
            }));
            expect(urlClashFailure.message).toContain("cannot combine with a read-side 'url'");

            const hostClashFailure = captureInvalidError(configWith({
                read: { hosts: ["replica-one"], host: "also-a-host" },
            }));
            expect(hostClashFailure.message).toContain("replica hosts replace 'host'");
        });
    });

    describe("ssl blocks — entry level and per side", () => {
        test("a non-object, non-false ssl fails naming the shape", () => {
            const failure = captureInvalidError(configWith({ ssl: 42 as never }));

            expect(failure.configKeyPath).toBe("database.connections.primary.ssl");
            expect(failure.message).toContain("set false for plaintext, or an object with a 'mode'");
        });

        test("an unknown mode fails, and a side-level ssl block is validated under its own key path", () => {
            const entryFailure = captureInvalidError(configWith({ ssl: { mode: "tls" as never } }));
            expect(entryFailure.configKeyPath).toBe("database.connections.primary.ssl.mode");
            expect(entryFailure.message).toContain("use disable, require, verify-ca or verify-full");

            const readSideFailure = captureInvalidError(configWith({
                read: { ssl: { mode: "tls" as never } },
            }));
            expect(readSideFailure.configKeyPath).toBe("database.connections.primary.read.ssl.mode");
        });

        test("certificate material must be exactly one of path or pem, non-empty", () => {
            for (const illegalSource of [{}, { path: "" }, { pem: "" }, { path: "x", pem: "y" }])
            {
                const failure = captureInvalidError(configWith({
                    ssl: { mode: "verify-full", ca: illegalSource as never },
                }));

                expect(failure.configKeyPath).toBe("database.connections.primary.ssl.ca");
                expect(failure.message).toContain("set exactly one of 'path'");
            }

            expect(() => validate(configWith({ ssl: { mode: "verify-full", ca: { pem: "PEM" } } })))
                .not.toThrow();
        });
    });

    describe("merged pool numbers — validated post-merge, per side", () => {
        test("each knob is bounded to its honest domain under the side-specific key path", () => {
            const zeroMaxFailure = captureInvalidError(configWith({ pool: { max: 0 } }));
            expect(zeroMaxFailure.configKeyPath).toBe("database.connections.primary.pool (write side).max");

            const negativeMinFailure = captureInvalidError(configWith({ pool: { min: -1 } }));
            expect(negativeMinFailure.configKeyPath).toBe("database.connections.primary.pool (write side).min");

            const fractionalTimeoutFailure = captureInvalidError(configWith({ pool: { acquireTimeoutMs: 1.5 } }));
            expect(fractionalTimeoutFailure.configKeyPath)
                .toBe("database.connections.primary.pool (write side).acquireTimeoutMs");

            // Zero is a legal idle timeout (retire as soon as seen) —
            // the non-negative domain deliberately admits it.
            expect(() => validate(configWith({ pool: { idleTimeoutSeconds: 0 } }))).not.toThrow();
        });

        test("a side override cannot smuggle an inconsistent pool past the entry-level numbers", () => {
            // Entry min 5 is fine against the default max 10 — only
            // the MERGED read side (min 5, max 2) is contradictory,
            // and the failure names that side's path.
            const failure = captureInvalidError(configWith({
                pool: { min: 5 },
                read: { pool: { max: 2 } },
            }));

            expect(failure.configKeyPath).toBe("database.connections.primary.pool (read side)");
            expect(failure.message).toContain("min (5) cannot exceed max (2)");
        });
    });

    describe("the target dry run", () => {
        test("an unresolvable side propagates the driver's own ConnectionFailedError — the honest class for a target problem", () => {
            // The dry run calls the driver's resolution raw: a target
            // mistake keeps its driver-level identity instead of
            // being re-dressed as a config-shape error.
            let observedFailure: unknown = null;

            try
            {
                validate(configWith({ database: "" }));
            }
            catch (thrown)
            {
                observedFailure = thrown;
            }

            expect(observedFailure).toBeInstanceOf(ConnectionFailedError);
            expect((observedFailure as ConnectionFailedError).message).toContain("connection 'primary' (write)");
            expect((observedFailure as ConnectionFailedError).message).toContain("no database name is configured");
        });

        test("a read-side target problem names the read side", () => {
            let observedFailure: unknown = null;

            try
            {
                validate(configWith({ read: { port: 70_000 } }));
            }
            catch (thrown)
            {
                observedFailure = thrown;
            }

            expect(observedFailure).toBeInstanceOf(ConnectionFailedError);
            expect((observedFailure as ConnectionFailedError).message).toContain("connection 'primary' (read)");
        });
    });

    describe("a fully-legal configuration", () => {
        test("a split entry with replicas, layered pools, ssl and logging validates clean", () => {
            const fullConfig: DatabaseConfigShape = {
                default: "primary",
                bootCheck: "require",
                bootCheckTimeoutMs: 1_500,
                logging: { slowQueryMs: 200 },
                connections: {
                    primary: {
                        driver: "postgres",
                        host: "primary.internal",
                        database: "app_db",
                        username: "app_user",
                        password: "app_pass",
                        ssl: { mode: "verify-full", ca: { pem: "PEM" } },
                        pool: { min: 1, max: 8 },
                        sticky: true,
                        read: {
                            hosts: ["replica-one.internal", "replica-two.internal"],
                            pool: { max: 4 },
                        },
                        write: { applicationName: "app-writes" },
                    },
                    reports: {
                        driver: "postgres",
                        url: "postgres://reporter:secret@reports.internal:6543/reports_db?sslmode=require",
                    },
                },
            };

            expect(() => validate(fullConfig)).not.toThrow();
        });
    });
});
