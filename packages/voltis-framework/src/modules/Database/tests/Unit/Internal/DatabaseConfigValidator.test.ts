import { describe, expect, test } from "bun:test";

import { ConnectionFailedError } from "@voltis/modules/Database/Errors/ConnectionFailedError";
import { DatabaseConfigInvalidError } from "@voltis/modules/Database/Errors/DatabaseConfigInvalidError";
import { DatabaseConfigValidator } from "@voltis/modules/Database/Internal/DatabaseConfigValidator";
import { PostgresDriver } from "@voltis/modules/Database/Drivers/Postgres/PostgresDriver";
import { TimerDelayCeiling } from "@voltis/modules/Database/Internal/TimerDelayCeiling";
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

type NumericConfigSetting = {
    /** The exact `configKeyPath` the validator must report. */
    readonly keyPath: string;
    /** Wording unique to the guard that must reject the value — pins WHICH check fired. */
    readonly domainWording: string;
    readonly configureWith: (numericValue: number) => DatabaseConfigShape;
};

/**
 * Every numeric setting the validator bounds — tree-level and per-side
 * pool alike. The table exists so the domain below is proven for ALL
 * of them rather than for whichever key a case happened to reach for.
 */
const NUMERIC_CONFIG_SETTINGS: readonly NumericConfigSetting[] = [
    {
        keyPath: "database.bootCheckTimeoutMs",
        domainWording: "it must be a positive integer",
        configureWith: (numericValue) => configWith({}, { bootCheckTimeoutMs: numericValue }),
    },
    {
        keyPath: "database.shutdownDrainGraceMs",
        domainWording: "it must be a non-negative integer",
        configureWith: (numericValue) => configWith({}, { shutdownDrainGraceMs: numericValue }),
    },
    {
        keyPath: "database.logging.slowQueryMs",
        domainWording: "it must be a positive integer",
        configureWith: (numericValue) => configWith({}, { logging: { slowQueryMs: numericValue } }),
    },
    {
        // slowQueryMs is deliberately null here: each logging key has
        // its own guard, so a disabled sibling must never skip this
        // one's validation (the shared-early-return regression class).
        keyPath: "database.logging.slowTransactionMs",
        domainWording: "it must be a positive integer",
        configureWith: (numericValue) => configWith({}, { logging: { slowQueryMs: null, slowTransactionMs: numericValue } }),
    },
    {
        keyPath: "database.streaming.idleTimeoutMs",
        domainWording: "it must be a positive integer",
        configureWith: (numericValue) => configWith({}, { streaming: { idleTimeoutMs: numericValue } }),
    },
    {
        keyPath: "database.orm.trackedObjectWarningThreshold",
        domainWording: "it must be a positive integer",
        configureWith: (numericValue) => configWith({}, { orm: { trackedObjectWarningThreshold: numericValue } }),
    },
    {
        keyPath: "database.transactions.defaultRetries",
        domainWording: "it must be a non-negative integer",
        configureWith: (numericValue) => configWith({}, { transactions: { defaultRetries: numericValue } }),
    },
    {
        keyPath: "database.transactions.idleInTransactionTimeoutMs",
        domainWording: "it must be a positive integer",
        configureWith: (numericValue) => configWith({}, { transactions: { idleInTransactionTimeoutMs: numericValue } }),
    },
    {
        keyPath: "database.connections.primary.pool (write side).min",
        domainWording: "it must be a non-negative integer",
        configureWith: (numericValue) => configWith({ pool: { min: numericValue } }),
    },
    {
        keyPath: "database.connections.primary.pool (write side).max",
        domainWording: "it must be a positive integer",
        configureWith: (numericValue) => configWith({ pool: { max: numericValue } }),
    },
    {
        keyPath: "database.connections.primary.pool (write side).acquireTimeoutMs",
        domainWording: "it must be a positive integer",
        configureWith: (numericValue) => configWith({ pool: { acquireTimeoutMs: numericValue } }),
    },
    {
        keyPath: "database.connections.primary.pool (write side).idleTimeoutSeconds",
        domainWording: "it must be a non-negative integer",
        configureWith: (numericValue) => configWith({ pool: { idleTimeoutSeconds: numericValue } }),
    },
    {
        keyPath: "database.connections.primary.pool (write side).maxLifetimeSeconds",
        domainWording: "it must be a positive integer",
        configureWith: (numericValue) => configWith({ pool: { maxLifetimeSeconds: numericValue } }),
    },
    {
        keyPath: "database.connections.primary.pool (write side).validatePingAfterIdleSeconds",
        domainWording: "it must be a non-negative integer",
        configureWith: (numericValue) => configWith({ pool: { validatePingAfterIdleSeconds: numericValue } }),
    },
];

/**
 * Values every numeric guard must refuse. `2 ** 53` and `1e21` are
 * the load-bearing pair: `Number.isInteger` accepts both, so only the
 * SAFE-integer half of a guard can turn them away. Infinity is
 * refused by either spelling and rides along because nothing else
 * pins it. All three are POSITIVE, so a sign check is never what
 * rejects them.
 */
const VALUES_OUTSIDE_THE_SAFE_INTEGER_DOMAIN: readonly number[] = [
    2 ** 53,                    // the first integer no longer exactly representable
    1e21,                       // an integer that stringifies to "1e+21" rather than digits
    Number.POSITIVE_INFINITY,
];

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

        test("shutdownDrainGraceMs accepts ZERO — an immediate force-close is a legal drain policy — and absence", () => {
            expect(() => validate(configWith({}, { shutdownDrainGraceMs: 0 }))).not.toThrow();
            expect(() => validate(configWith({}, { shutdownDrainGraceMs: 5_000 }))).not.toThrow();
            expect(() => validate(configWith({}))).not.toThrow();
        });
    });

    describe("database.logging", () => {
        test("slowQueryMs null (off) and absence both pass; zero and fractions fail naming the key", () => {
            expect(() => validate(configWith({}, { logging: { slowQueryMs: null } }))).not.toThrow();
            expect(() => validate(configWith({}, { logging: { slowQueryMs: 250 } }))).not.toThrow();

            const failure = captureInvalidError(configWith({}, { logging: { slowQueryMs: 0 } }));
            expect(failure.configKeyPath).toBe("database.logging.slowQueryMs");
        });

        test("slowTransactionMs null (off), absence, and a positive integer all pass beside any slowQueryMs state", () => {
            expect(() => validate(configWith({}, { logging: { slowQueryMs: null, slowTransactionMs: null } }))).not.toThrow();
            expect(() => validate(configWith({}, { logging: { slowQueryMs: 250 } }))).not.toThrow();
            expect(() => validate(configWith({}, { logging: { slowQueryMs: null, slowTransactionMs: 2_000 } }))).not.toThrow();
        });

        test("Regression: a null slowQueryMs must not short-circuit the sibling's guard — an illegal slowTransactionMs still fails, naming ITS key", () => {
            // The guarded bug class: one early return covering a whole
            // config block silently skips every later key's validation
            // whenever the first key is off.
            const failure = captureInvalidError(configWith({}, { logging: { slowQueryMs: null, slowTransactionMs: 0 } }));

            expect(failure.configKeyPath).toBe("database.logging.slowTransactionMs");
            expect(failure.message).toContain("it must be a positive integer");
        });

        test("the block is usable one key at a time — slowTransactionMs alone, with slowQueryMs omitted entirely, passes", () => {
            // Regression: slowQueryMs was the block's one required key,
            // so turning on ONLY transaction logging was a type error
            // and a boot failure — making its own documented "Default
            // null" unreachable.
            expect(() => validate(configWith({}, { logging: { slowTransactionMs: 2_000 } }))).not.toThrow();
            expect(() => validate(configWith({}, { logging: {} }))).not.toThrow();
        });

        test("a non-object logging block fails naming the block's key path — never a TypeError reading keys off null", () => {
            const nullBlockFailure = captureInvalidError(configWith({}, { logging: null as never }));
            expect(nullBlockFailure.configKeyPath).toBe("database.logging");
            expect(nullBlockFailure.message).toContain("must be a plain object");

            const stringBlockFailure = captureInvalidError(configWith({}, { logging: "verbose" as never }));
            expect(stringBlockFailure.configKeyPath).toBe("database.logging");
        });

        test("an ARRAY logging block fails the same way — typeof calls an array an object, the guard must not", () => {
            const arrayBlockFailure = captureInvalidError(configWith({}, { logging: [2_000] as never }));
            expect(arrayBlockFailure.configKeyPath).toBe("database.logging");
            expect(arrayBlockFailure.message).toContain("must be a plain object");
        });
    });

    describe("database.transactions", () => {
        test("an absent transactions block passes — every key is optional with a code-side default", () => {
            expect(() => validate(configWith({}))).not.toThrow();
        });

        test("defaultRetries accepts ZERO — retry deliberately off is the shipped default — and plain positive counts", () => {
            expect(() => validate(configWith({}, { transactions: { defaultRetries: 0 } }))).not.toThrow();
            expect(() => validate(configWith({}, { transactions: { defaultRetries: 3 } }))).not.toThrow();
        });

        test("a negative defaultRetries fails naming the key and the non-negative domain", () => {
            const failure = captureInvalidError(configWith({}, { transactions: { defaultRetries: -1 } }));

            expect(failure.configKeyPath).toBe("database.transactions.defaultRetries");
            expect(failure.message).toContain("it must be a non-negative integer");
        });

        test("idleInTransactionTimeoutMs accepts null (off) and a positive integer — but rejects ZERO, which would be a second spelling of null", () => {
            // The per-call transaction option keeps 0 as Postgres's
            // "disabled for this transaction"; at the CONFIG level that
            // meaning already belongs to null, so 0 is refused rather
            // than shipped as a synonym.
            expect(() => validate(configWith({}, { transactions: { idleInTransactionTimeoutMs: null } }))).not.toThrow();
            expect(() => validate(configWith({}, { transactions: { idleInTransactionTimeoutMs: 60_000 } }))).not.toThrow();

            const failure = captureInvalidError(configWith({}, { transactions: { idleInTransactionTimeoutMs: 0 } }));
            expect(failure.configKeyPath).toBe("database.transactions.idleInTransactionTimeoutMs");
            expect(failure.message).toContain("it must be a positive integer");
        });

        test("idleInTransactionTimeoutMs is bounded by the engine's 32-bit setting domain — the maximum passes, one past it fails naming the cap", () => {
            // Above the int32 ceiling the value would pass a bare
            // safe-integer check and then fail at the SERVER mid-recipe
            // — a Postgres error instead of this key path.
            expect(() => validate(configWith({}, { transactions: { idleInTransactionTimeoutMs: 2_147_483_647 } }))).not.toThrow();

            const failure = captureInvalidError(configWith({}, {
                transactions: { idleInTransactionTimeoutMs: 2_147_483_648 },
            }));
            expect(failure.configKeyPath).toBe("database.transactions.idleInTransactionTimeoutMs");
            expect(failure.message).toContain("2147483647");
        });

        test("a non-object transactions block fails naming the block's key path — never a TypeError reading keys off null", () => {
            const nullBlockFailure = captureInvalidError(configWith({}, { transactions: null as never }));
            expect(nullBlockFailure.configKeyPath).toBe("database.transactions");
            expect(nullBlockFailure.message).toContain("must be a plain object");

            const numberBlockFailure = captureInvalidError(configWith({}, { transactions: 3 as never }));
            expect(numberBlockFailure.configKeyPath).toBe("database.transactions");
        });

        test("an ARRAY transactions block fails the same way — typeof calls an array an object, the guard must not", () => {
            const arrayBlockFailure = captureInvalidError(configWith({}, { transactions: [3] as never }));
            expect(arrayBlockFailure.configKeyPath).toBe("database.transactions");
            expect(arrayBlockFailure.message).toContain("must be a plain object");
        });

        test("afterCommitHookFailure accepts both documented policies and rejects anything else naming them", () => {
            expect(() => validate(configWith({}, { transactions: { afterCommitHookFailure: "log" } }))).not.toThrow();
            expect(() => validate(configWith({}, { transactions: { afterCommitHookFailure: "throw" } }))).not.toThrow();

            const failure = captureInvalidError(configWith({}, {
                transactions: { afterCommitHookFailure: "shout" as never },
            }));
            expect(failure.configKeyPath).toBe("database.transactions.afterCommitHookFailure");
            expect(failure.message).toContain("received 'shout'");
            expect(failure.message).toContain('use "log" or "throw"');
        });
    });


    describe("database.annotations", () => {
        test("an absent block, an empty one, and either boolean all pass — annotation is opt-in with a code-side default", () => {
            expect(() => validate(configWith({}))).not.toThrow();
            expect(() => validate(configWith({}, { annotations: {} }))).not.toThrow();
            expect(() => validate(configWith({}, { annotations: { enabled: true } }))).not.toThrow();
            expect(() => validate(configWith({}, { annotations: { enabled: false } }))).not.toThrow();
        });

        test.each([
            ["an array", [] as never],
            ["null", null as never],
            ["a string", "on" as never],
        ])("%s in place of the block fails naming the block, never a TypeError reading keys off it", (_label, blockValue) => {
            const failure = captureInvalidError(configWith({}, { annotations: blockValue }));

            expect(failure.configKeyPath).toBe("database.annotations");
            expect(failure.message).toContain("when present, it must be a plain object.");
        });

        test("a truthy non-boolean is refused by name — 'yes' is not a boolean, and silently enabling on it would be a guess", () => {
            const failure = captureInvalidError(configWith({}, { annotations: { enabled: "yes" as never } }));

            expect(failure.configKeyPath).toBe("database.annotations.enabled");
            expect(failure.message).toContain("it must be a boolean — received yes.");
        });
    });

    describe("database.streaming", () => {
        test("an absent block, an empty one, a null window (off) and a positive one all pass", () => {
            expect(() => validate(configWith({}))).not.toThrow();
            expect(() => validate(configWith({}, { streaming: {} }))).not.toThrow();
            expect(() => validate(configWith({}, { streaming: { idleTimeoutMs: null } }))).not.toThrow();
            expect(() => validate(configWith({}, { streaming: { idleTimeoutMs: 30_000 } }))).not.toThrow();
        });

        test("zero is refused rather than read as off — null is the one spelling for a watchdog nobody wants", () => {
            const failure = captureInvalidError(configWith({}, { streaming: { idleTimeoutMs: 0 } }));

            expect(failure.configKeyPath).toBe("database.streaming.idleTimeoutMs");
            expect(failure.message).toContain("it must be a positive integer");
        });

        test("a fraction is refused — a timer delay is whole milliseconds", () => {
            const failure = captureInvalidError(configWith({}, { streaming: { idleTimeoutMs: 1.5 } }));

            expect(failure.configKeyPath).toBe("database.streaming.idleTimeoutMs");
        });

        test("a window past the timer's own delay ceiling is refused, naming the ceiling — a longer delay would fire at once", () => {
            const failure = captureInvalidError(configWith({}, { streaming: { idleTimeoutMs: 2 ** 31 } }));

            expect(failure.configKeyPath).toBe("database.streaming.idleTimeoutMs");
            expect(failure.message).toContain(`delay ceiling is ${TimerDelayCeiling.MAXIMUM_DELAY_MS}`);
        });

        test("the ceiling itself is legal — the bound is inclusive", () => {
            expect(() => validate(configWith({}, { streaming: { idleTimeoutMs: TimerDelayCeiling.MAXIMUM_DELAY_MS } })))
                .not.toThrow();
        });

        test("an array in place of the block fails naming the block", () => {
            const failure = captureInvalidError(configWith({}, { streaming: [] as never }));

            expect(failure.configKeyPath).toBe("database.streaming");
            expect(failure.message).toContain("when present, it must be a plain object.");
        });
    });

    describe("database.orm", () => {
        test("an absent block, an empty one, a null threshold (off), a positive one and either boolean all pass", () => {
            expect(() => validate(configWith({}))).not.toThrow();
            expect(() => validate(configWith({}, { orm: {} }))).not.toThrow();
            expect(() => validate(configWith({}, { orm: { trackedObjectWarningThreshold: null } }))).not.toThrow();
            expect(() => validate(configWith({}, { orm: { trackedObjectWarningThreshold: 1 } }))).not.toThrow();
            expect(() => validate(configWith({}, { orm: { warnUnstagedChangesInProduction: true } }))).not.toThrow();
            expect(() => validate(configWith({}, { orm: { warnUnstagedChangesInProduction: false } }))).not.toThrow();
        });

        test.each([
            ["zero, which would be a second spelling of null", 0],
            ["a negative count", -1],
            ["a fraction", 2.5],
            ["NaN", Number.NaN],
        ])("a threshold of %s is refused, naming the threshold's path", (_, threshold) => {
            const failure = captureInvalidError(configWith({}, { orm: { trackedObjectWarningThreshold: threshold } }));

            expect(failure.configKeyPath).toBe("database.orm.trackedObjectWarningThreshold");
            expect(failure.message).toContain(`it must be a positive integer — received ${String(threshold)}.`);
        });

        test("a threshold written as a string is refused rather than read as a number", () => {
            const failure = captureInvalidError(configWith({}, { orm: { trackedObjectWarningThreshold: "100" as never } }));

            expect(failure.configKeyPath).toBe("database.orm.trackedObjectWarningThreshold");
            expect(failure.message).toContain("it must be a positive integer — received 100.");
        });

        test.each([
            ["a string", "yes", "received yes."],
            ["a number", 1, "received 1."],
            ["null", null, "received null."],
        ])("warnUnstagedChangesInProduction given %s is refused, naming its path", (_, settingValue, receivedPhrase) => {
            const failure = captureInvalidError(configWith({}, { orm: { warnUnstagedChangesInProduction: settingValue as never } }));

            expect(failure.configKeyPath).toBe("database.orm.warnUnstagedChangesInProduction");
            expect(failure.message).toContain(`it must be a boolean — ${receivedPhrase}`);
        });

        test.each([
            ["an array", []],
            ["null", null],
            ["a boolean", true],
        ])("%s in place of the block fails naming the block", (_, blockValue) => {
            const failure = captureInvalidError(configWith({}, { orm: blockValue as never }));

            expect(failure.configKeyPath).toBe("database.orm");
            expect(failure.message).toContain("when present, it must be a plain object.");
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
        test.each([
            ["a string", "replica.internal"],
            ["a number", 5],
            ["null", null],
        ])("a read side given as %s rather than an object of overrides fails naming the side key", (_label, side) => {
            const failure = captureInvalidError(configWith({ read: side as never }));

            expect(failure.configKeyPath).toBe("database.connections.primary.read");
            expect(failure.message).toContain("a side must be an object of overrides.");
        });

        test("an empty list and non-string entries fail naming the hosts key", () => {
            const emptyFailure = captureInvalidError(configWith({ read: { hosts: [] } }));
            expect(emptyFailure.configKeyPath).toBe("database.connections.primary.read.hosts");
            expect(emptyFailure.message).toContain("non-empty list of replica hosts");

            const blankEntryFailure = captureInvalidError(configWith({ read: { hosts: [""] } }));
            expect(blankEntryFailure.message).toContain("every replica host must be a non-empty string");

            const numericEntryFailure = captureInvalidError(configWith({ read: { hosts: [42 as never] } }));
            expect(numericEntryFailure.message).toContain("every replica host must be a non-empty string");
        });

        test("hosts cannot combine with a url on the MERGED read side — a base-level url would win resolution and the replicas would never be contacted", () => {
            // Regression: only a url declared ON the read side used to be
            // rejected, but a base-level url survives the read-side
            // merge and wins target resolution — so the template's easy
            // mistake (url: env('DB_URL') at the base, read.hosts
            // uncommented below it) validated clean while every read
            // silently went to the url's host.
            const baseUrlFailure = captureInvalidError(configWith({
                url: "postgres://u@primary.internal/db",
                read: { hosts: ["replica-one", "replica-two"] },
            }));
            expect(baseUrlFailure.configKeyPath).toBe("database.connections.primary.read.hosts");
            expect(baseUrlFailure.message).toContain("the url wins target resolution");
            expect(baseUrlFailure.message).toContain("read: { url: null, hosts: [...] }");

            const readSideUrlFailure = captureInvalidError(configWith({
                read: { hosts: ["replica-one"], url: "postgres://u@h/db" },
            }));
            expect(readSideUrlFailure.message).toContain("the url wins target resolution");
        });

        test("clearing the base url for reads is the sanctioned combination — url: null beside hosts validates clean", () => {
            expect(() => validate(configWith({
                url: "postgres://u@primary.internal/db",
                read: { url: null, hosts: ["replica-one", "replica-two"] },
            }))).not.toThrow();

            // And a base url beside a read side overriding only a
            // discrete-stay field (never carried by the url) is a
            // perfectly normal split entry.
            expect(() => validate(configWith({
                url: "postgres://u@primary.internal/db",
                read: { statementTimeoutMs: 5_000 },
            }))).not.toThrow();
        });

        test("hosts cannot combine with a read-side host — each carries its own single-host claim", () => {
            const hostClashFailure = captureInvalidError(configWith({
                read: { hosts: ["replica-one"], host: "also-a-host" },
            }));
            expect(hostClashFailure.message).toContain("replica hosts replace 'host'");
        });
    });

    describe("side identity overrides versus a winning url", () => {
        // Regression: url-wins-whole silently discarded ANY identity
        // field declared on a side whose merged view still resolved
        // from a url — `read: { host: 'replica.internal' }` beside a
        // base DB_URL sent every read to the url's host, exactly the
        // defeated intent the read.hosts check already rejected. The
        // rejection now covers every identity field, on both sides.

        test("every identity field declared on the READ side fails when the merged side resolves from a base url — under its own key path", () => {
            const identityOverrides = {
                host: "replica.internal",
                port: 6543,
                database: "reports",
                username: "reader",
                password: "reader-secret",
            } as const;

            for (const [fieldName, fieldValue] of Object.entries(identityOverrides))
            {
                const failure = captureInvalidError(configWith({
                    url: "postgres://u@primary.internal/db",
                    read: { [fieldName]: fieldValue },
                }));

                expect(failure.configKeyPath).toBe(`database.connections.primary.read.${fieldName}`);
                expect(failure.message).toContain(`a '${fieldName}' override on the read side is discarded`);
                expect(failure.message).toContain("read: { url: null, ... }");
            }
        });

        test("the WRITE side is guarded identically — a write-side host beside a base url fails under the write path", () => {
            const failure = captureInvalidError(configWith({
                url: "postgres://u@primary.internal/db",
                write: { host: "writer.internal" },
            }));

            expect(failure.configKeyPath).toBe("database.connections.primary.write.host");
            expect(failure.message).toContain("on the write side is discarded");
        });

        test("a side's OWN url beside its own discrete fields fails the same rule — the url wins over its neighbours too", () => {
            const failure = captureInvalidError(configWith({
                read: { url: "postgres://reader@replica.internal/db", host: "also-a-host" },
            }));

            expect(failure.configKeyPath).toBe("database.connections.primary.read.host");
            expect(failure.message).toContain("the url wins target resolution");
        });

        test("clearing the url for the side makes its identity overrides count — url: null beside discrete fields validates clean", () => {
            expect(() => validate(configWith({
                url: "postgres://u@primary.internal/db",
                read: { url: null, host: "replica.internal", password: "reader-secret" },
            }))).not.toThrow();
        });

        test("ENTRY-level url beside entry-level discrete fields stays legal — the template's documented DB_URL fallback pattern", () => {
            // `url: env('DB_URL', null)` above discrete fields is the
            // shipped dev/prod switch: the url wins when set, the
            // discrete fields serve when it is not. This guard is
            // side-only by design and must never creep to the entry
            // level.
            expect(() => validate(configWith({
                url: "postgres://u@primary.internal/db",
            }))).not.toThrow();
        });

        test("non-identity side overrides stay legal beside a winning url — ssl and the discrete-stay fields are never discarded", () => {
            // An explicit ssl block WINS over a url's sslmode, and
            // applicationName / searchPath / statementTimeoutMs stay
            // discrete under url-wins-whole — all four remain
            // meaningful per-side overrides for a url-resolved side.
            expect(() => validate(configWith({
                url: "postgres://u@primary.internal/db",
                read: { ssl: { mode: "verify-full" }, applicationName: "reporting", statementTimeoutMs: 5_000 },
            }))).not.toThrow();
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

        test.each([
            ["a bare string", "/etc/ssl/ca.pem"],
            ["a number", 5],
            ["null", null],
        ])("certificate material given as %s rather than a source object fails naming the shape it takes", (_label, source) => {
            const failure = captureInvalidError(configWith({ ssl: { mode: "verify-full", ca: source as never } }));

            expect(failure.configKeyPath).toBe("database.connections.primary.ssl.ca");
            expect(failure.message).toContain("certificate material is { path: ... } or { pem: ... }.");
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

        test("a client certificate without its key fails AT BOOT — a half-configured mTLS pair must never boot clean and fail at the first query", () => {
            // Regression: the cert/key pairing used to be checked only by
            // the TLS mapper at connect time, so under bootCheck 'off' a
            // half-configured pair booted clean and surfaced as a
            // ConnectionFailedError at the first physical connection.
            const certOnlyFailure = captureInvalidError(configWith({
                ssl: { mode: "verify-full", cert: { pem: "CERT" } },
            }));

            expect(certOnlyFailure.configKeyPath).toBe("database.connections.primary.ssl");
            expect(certOnlyFailure.message).toContain("set both 'cert' and 'key', or neither");
        });

        test("a key without its certificate fails the same pairing rule — on a SIDE-level ssl block under its own key path", () => {
            const keyOnlyFailure = captureInvalidError(configWith({
                read: { host: "replica.internal", ssl: { mode: "require", key: { pem: "KEY" } } },
            }));

            expect(keyOnlyFailure.configKeyPath).toBe("database.connections.primary.read.ssl");
            expect(keyOnlyFailure.message).toContain("set both 'cert' and 'key', or neither");
        });

        test("cert and key together pass the pairing rule", () => {
            expect(() => validate(configWith({
                ssl: { mode: "verify-full", cert: { pem: "CERT" }, key: { pem: "KEY" } },
            }))).not.toThrow();
        });
    });

    describe("merged pool numbers — validated post-merge, per side", () => {
        test("each setting is bounded to its honest domain under the side-specific key path", () => {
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

        test("resetSessionOnRelease accepts the three documented modes and rejects anything else naming them", () => {
            expect(() => validate(configWith({ pool: { resetSessionOnRelease: "auto" } }))).not.toThrow();
            expect(() => validate(configWith({ pool: { resetSessionOnRelease: "always" } }))).not.toThrow();
            expect(() => validate(configWith({ pool: { resetSessionOnRelease: "off" } }))).not.toThrow();

            const failure = captureInvalidError(configWith({
                pool: { resetSessionOnRelease: "sometimes" as never },
            }));
            expect(failure.configKeyPath).toBe("database.connections.primary.pool (write side).resetSessionOnRelease");
            expect(failure.message).toContain("received 'sometimes'");
            expect(failure.message).toContain('use "auto", "always" or "off"');
        });

        test("the pool BLOCK's own shape is guarded before the merge reads it — null, a bare number, and an array all fail on the block's key path", () => {
            // Regression: `pool: null` used to surface as a bare
            // TypeError inside the merger's Object.entries, and
            // `pool: 10` silently discarded the operator's sizing —
            // the one enumerated block had no shape guard.
            const nullPoolFailure = captureInvalidError(configWith({ pool: null as never }));
            expect(nullPoolFailure.configKeyPath).toBe("database.connections.primary.pool");
            expect(nullPoolFailure.message).toContain("must be a plain object");

            const numberPoolFailure = captureInvalidError(configWith({ pool: 10 as never }));
            expect(numberPoolFailure.configKeyPath).toBe("database.connections.primary.pool");
            expect(numberPoolFailure.message).toContain("must be a plain object");

            const arrayPoolFailure = captureInvalidError(configWith({ pool: [10] as never }));
            expect(arrayPoolFailure.configKeyPath).toBe("database.connections.primary.pool");
            expect(arrayPoolFailure.message).toContain("must be a plain object");
        });

        test("a SIDE's pool block gets the same shape guard, on the side's own key path", () => {
            const sidePoolFailure = captureInvalidError(configWith({ read: { pool: null as never } }));
            expect(sidePoolFailure.configKeyPath).toBe("database.connections.primary.read.pool");
            expect(sidePoolFailure.message).toContain("must be a plain object");
        });
    });

    describe("the safe-integer domain — proven for every numeric setting, not just the one a case picked", () => {
        for (const setting of NUMERIC_CONFIG_SETTINGS)
        {
            test(`${setting.keyPath} refuses values outside the safe-integer domain`, () => {
                // Pinning the domain wording is what makes this
                // specific rather than merely "it threw": `pool.min`
                // at 2 ** 53 would still be rejected if the guard
                // were weakened to bare Number.isInteger — but by the
                // min-cannot-exceed-max check, a different validator
                // reporting a different key path.
                for (const unrepresentableValue of VALUES_OUTSIDE_THE_SAFE_INTEGER_DOMAIN)
                {
                    const failure = captureInvalidError(setting.configureWith(unrepresentableValue));

                    expect(failure.configKeyPath).toBe(setting.keyPath);
                    expect(failure.message).toContain(setting.domainWording);
                }
            });
        }

        test("the rejection echoes the value the way a wire format would receive it — 1e21 renders as '1e+21', not as digits", () => {
            // The concrete harm behind the domain: past 1e21 a number
            // stringifies to exponential notation, which a consumer
            // expecting digits silently drops.
            const failure = captureInvalidError(configWith({ pool: { max: 1e21 } }));

            expect(failure.message).toContain("received 1e+21");
        });

        test("MAX_SAFE_INTEGER itself passes — the bound sits at the representable edge, never at an arbitrary cap", () => {
            // The domain is what the runtime can carry exactly, not a
            // taste limit on how long a connection may live.
            expect(() => validate(configWith({ pool: { maxLifetimeSeconds: Number.MAX_SAFE_INTEGER } })))
                .not.toThrow();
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
