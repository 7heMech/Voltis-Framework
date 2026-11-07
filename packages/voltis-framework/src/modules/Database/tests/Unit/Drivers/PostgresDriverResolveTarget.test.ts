import { describe, expect, test } from "bun:test";

import { ConnectionFailedError } from "@voltis/modules/Database/Errors/ConnectionFailedError";
import { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import { PostgresDriver } from "@voltis/modules/Database/Drivers/Postgres/PostgresDriver";
import { SslMode } from "@voltis/modules/Database/Types/SslMode";
import type { ConnectionSideConfig } from "@voltis/modules/Database/Config/DatabaseConfig";
import type { ResolvedConnectionTarget } from "@voltis/modules/Database/Types/ResolvedConnectionTarget";

const driver = new PostgresDriver();

const DISCRETE_BASE: ConnectionSideConfig = {
    host: "db.example.test",
    port: 6543,
    database: "app_db",
    username: "app_user",
    password: "app_pass",
};

function resolveWith(configuration: ConnectionSideConfig): ResolvedConnectionTarget
{
    return driver.resolveTarget({
        connectionName: "primary",
        side: ConnectionSide.Write,
        configuration,
        fallbackApplicationName: "fallback-app",
    });
}

/**
 * Runs a resolution expected to fail and hands back the thrown
 * `ConnectionFailedError` so each case pins WHICH validator fired —
 * resolution has a dozen distinct failure paths and a bare "it threw"
 * would pass for the wrong one.
 */
function captureResolutionFailure(configuration: ConnectionSideConfig): ConnectionFailedError
{
    try
    {
        resolveWith(configuration);
    }
    catch (thrown)
    {
        expect(thrown).toBeInstanceOf(ConnectionFailedError);

        return thrown as ConnectionFailedError;
    }

    throw new Error("expected the resolution to throw ConnectionFailedError, but it returned a target");
}

describe("PostgresDriver.resolveTarget", () => {
    describe("a url wins WHOLE for the identity fields", () => {
        test("every identity field comes from the URL and the discrete stale values are ignored entirely", () => {
            // The rule that keeps stale dev defaults out of a cloud
            // URL setup: identity is never mixed per-field.
            const target = resolveWith({
                url: "postgres://cloud_user:cloud_pass@cloud-host:7654/cloud_db",
                host: "stale-local-host",
                port: 5432,
                database: "stale_db",
                username: "stale_user",
                password: "stale_pass",
                applicationName: "checkout-service",
                searchPath: ["app", "public"],
                statementTimeoutMs: 1_234,
            });

            expect(target.host).toBe("cloud-host");
            expect(target.port).toBe(7654);
            expect(target.database).toBe("cloud_db");
            expect(target.username).toBe("cloud_user");
            expect(target.password).toBe("cloud_pass");

            // The session fields are NOT identity — they still come
            // from the discrete configuration beside the URL.
            expect(target.applicationName).toBe("checkout-service");
            expect(target.searchPath).toEqual(["app", "public"]);
            expect(target.statementTimeoutMs).toBe(1_234);
        });

        test("a null url reads as unset — the natural env('DB_URL', null) result resolves from discrete fields", () => {
            const target = resolveWith({ ...DISCRETE_BASE, url: null });

            expect(target.host).toBe("db.example.test");
            expect(target.database).toBe("app_db");
        });

        test("an empty-string url reads as unset too", () => {
            const target = resolveWith({ ...DISCRETE_BASE, url: "" });

            expect(target.host).toBe("db.example.test");
        });
    });

    describe("url component parsing", () => {
        test("an omitted port defaults to 5432", () => {
            expect(resolveWith({ url: "postgres://u@h/db" }).port).toBe(5432);
        });

        test("percent-encoded components decode — the cloud-password contract", () => {
            const target = resolveWith({ url: "postgres://we%2Fird:p%40ss@h/my%20db" });

            expect(target.username).toBe("we/ird");
            expect(target.password).toBe("p@ss");
            expect(target.database).toBe("my db");
        });

        test("a URL with no password resolves password null — and an empty one after the colon does too", () => {
            expect(resolveWith({ url: "postgres://user@h/db" }).password).toBe(null);
            expect(resolveWith({ url: "postgres://user:@h/db" }).password).toBe(null);
        });

        test("a bracketed IPv6 host loses its brackets on the target", () => {
            expect(resolveWith({ url: "postgres://u@[::1]:5433/db" }).host).toBe("::1");
        });

        test("both postgres:// and postgresql:// schemes are accepted, case-insensitively", () => {
            expect(resolveWith({ url: "postgres://u@h/db" }).database).toBe("db");
            expect(resolveWith({ url: "postgresql://u@h/db" }).database).toBe("db");
            expect(resolveWith({ url: "POSTGRES://u@h/db" }).database).toBe("db");
        });
    });

    describe("url failure paths — each pinned to its own validator", () => {
        test("an unparseable URL fails as malformed WITHOUT echoing the raw value and WITHOUT a cause — the parser error would leak the password", () => {
            const failure = captureResolutionFailure({ url: "::::secret-password::::" });

            expect(failure.message).toContain("the connection URL is malformed");
            expect(failure.message).toContain("connection 'primary' (write)");
            expect(failure.message).not.toContain("secret-password");
            expect(failure.cause).toBeUndefined();
        });

        test("an unbracketed IPv6 host cannot parse — malformed, with the bracketed form as the working alternative", () => {
            const failure = captureResolutionFailure({ url: "postgres://u@::1:5432/db" });

            expect(failure.message).toContain("the connection URL is malformed");
        });

        test("a port beyond 65535 is rejected by the URL parser itself — surfacing as malformed", () => {
            const failure = captureResolutionFailure({ url: "postgres://u@h:70000/db" });

            expect(failure.message).toContain("the connection URL is malformed");
        });

        test("port 0 parses as a URL but fails the honest port domain", () => {
            const failure = captureResolutionFailure({ url: "postgres://u@h:0/db" });

            expect(failure.message).toContain("the port 0 is outside the legal 1-65535 range");
        });

        test("a non-postgres scheme fails naming the scheme and the two accepted ones", () => {
            const failure = captureResolutionFailure({ url: "mysql://a:b@c/d" });

            expect(failure.message).toContain("the connection URL scheme 'mysql' is not supported");
            expect(failure.message).toContain("postgres:// or postgresql://");
        });

        test("a URL naming no user fails — including the empty-user-with-password form", () => {
            expect(captureResolutionFailure({ url: "postgres://localhost/db" }).message)
                .toContain("the connection URL names no user");
            expect(captureResolutionFailure({ url: "postgres://:pw@localhost/db" }).message)
                .toContain("the connection URL names no user");
        });

        test("invalid percent-encoding in the password names the component and never echoes the value", () => {
            const failure = captureResolutionFailure({ url: "postgres://user:p%zzss@h/db" });

            expect(failure.message).toContain("the connection URL password is not valid percent-encoding");
            expect(failure.message).not.toContain("p%zz");
        });

        test("a URL naming no database fails — bare, and with only a trailing slash", () => {
            expect(captureResolutionFailure({ url: "postgres://u@h" }).message)
                .toContain("the connection URL names no database");
            expect(captureResolutionFailure({ url: "postgres://u@h/" }).message)
                .toContain("the connection URL names no database");
        });

        test("a multi-segment path fails — the path must name exactly one database", () => {
            const failure = captureResolutionFailure({ url: "postgres://u@h/db/extra" });

            expect(failure.message).toContain("the connection URL path must name exactly one database");
        });

        test("any query parameter besides sslmode fails loud naming it — a dropped parameter would change behaviour silently", () => {
            const failure = captureResolutionFailure({ url: "postgres://u@h/db?channel_binding=prefer" });

            expect(failure.message).toContain("unsupported query parameter 'channel_binding'");
            expect(failure.message).toContain("'sslmode' is the only supported parameter");
        });

        test("an unknown sslmode value fails listing the four accepted ones", () => {
            const failure = captureResolutionFailure({ url: "postgres://u@h/db?sslmode=bogus" });

            expect(failure.message).toContain("sslmode 'bogus' is not supported");
            expect(failure.message).toContain("disable, require, verify-ca or verify-full");
        });
    });

    describe("ssl normalisation — resolved means normalised", () => {
        test("a URL sslmode maps onto the target; disable and absence both mean plaintext null", () => {
            expect(resolveWith({ url: "postgres://u@h/db?sslmode=require" }).ssl).toEqual({ mode: SslMode.Require });
            expect(resolveWith({ url: "postgres://u@h/db?sslmode=verify-full" }).ssl)
                .toEqual({ mode: SslMode.VerifyFull });
            expect(resolveWith({ url: "postgres://u@h/db?sslmode=disable" }).ssl).toBe(null);
            expect(resolveWith({ url: "postgres://u@h/db" }).ssl).toBe(null);
        });

        test("a repeated sslmode parameter resolves to the last occurrence", () => {
            expect(resolveWith({ url: "postgres://u@h/db?sslmode=require&sslmode=disable" }).ssl).toBe(null);
        });

        test("an explicit ssl block beats the URL sslmode in both directions", () => {
            // `ssl: false` here is a genuine operator statement — a
            // hand-written value, or `DatabaseSsl.fromEnv()` under an
            // explicit DB_SSL_MODE=disable. An UNSET family never
            // produces it (fromEnv maps unset to undefined), so this
            // precedence only ever fires on a real decision.
            const explicitOff = resolveWith({ url: "postgres://u@h/db?sslmode=require", ssl: false });
            const explicitOn = resolveWith({
                url: "postgres://u@h/db?sslmode=disable",
                ssl: { mode: SslMode.VerifyFull },
            });

            expect(explicitOff.ssl).toBe(null);
            expect(explicitOn.ssl).toEqual({ mode: SslMode.VerifyFull });
        });

        test("an undefined ssl — the unset DB_SSL_* family's shape — falls through to the URL sslmode", () => {
            // Regression: the shipped config puts `url: env('DB_URL',
            // null)` beside `ssl: DatabaseSsl.fromEnv()`, and an unset
            // family once arrived here as `ssl: false` — an explicit
            // off that outranked the URL, so a pasted
            // `?sslmode=require` resolved to a PLAINTEXT target. An
            // unset family now yields `undefined`, and the URL's
            // setting takes effect.
            expect(resolveWith({ url: "postgres://u@h/db?sslmode=require", ssl: undefined }).ssl)
                .toEqual({ mode: SslMode.Require });
            expect(resolveWith({ url: "postgres://u@h/db?sslmode=verify-full", ssl: undefined }).ssl)
                .toEqual({ mode: SslMode.VerifyFull });
        });

        test("the two plaintext shorthands normalise identically on the discrete path", () => {
            expect(resolveWith({ ...DISCRETE_BASE, ssl: false }).ssl).toBe(null);
            expect(resolveWith({ ...DISCRETE_BASE, ssl: { mode: SslMode.Disable } }).ssl).toBe(null);
            expect(resolveWith({ ...DISCRETE_BASE, ssl: { mode: SslMode.Require } }).ssl)
                .toEqual({ mode: SslMode.Require });
        });
    });

    describe("discrete-field resolution", () => {
        test("maps the configured fields with connectionName and side carried for diagnostics", () => {
            const target = driver.resolveTarget({
                connectionName: "analytics",
                side: ConnectionSide.Read,
                configuration: DISCRETE_BASE,
                fallbackApplicationName: "fallback-app",
            });

            expect(target.connectionName).toBe("analytics");
            expect(target.side).toBe(ConnectionSide.Read);
            expect(target.host).toBe("db.example.test");
            expect(target.port).toBe(6543);
            expect(target.database).toBe("app_db");
            expect(target.username).toBe("app_user");
            expect(target.password).toBe("app_pass");
        });

        test("an omitted host defaults to localhost and an omitted port to 5432", () => {
            const target = resolveWith({ database: "db", username: "u" });

            expect(target.host).toBe("localhost");
            expect(target.port).toBe(5432);
        });

        test("a unix-socket directory path is a legal host — sockets are configured via the discrete field, never a URL", () => {
            expect(resolveWith({ ...DISCRETE_BASE, host: "/var/run/postgresql" }).host).toBe("/var/run/postgresql");
        });

        test("an omitted or null password resolves to null — the trust/socket posture", () => {
            expect(resolveWith({ host: "h", database: "db", username: "u" }).password).toBe(null);
            expect(resolveWith({ host: "h", database: "db", username: "u", password: null }).password).toBe(null);
        });

        test("an empty host fails loud rather than silently meaning localhost", () => {
            const failure = captureResolutionFailure({ ...DISCRETE_BASE, host: "" });

            expect(failure.message).toContain("the configured 'host' is empty");
        });

        test("a missing or empty database fails pointing at the two ways to set one", () => {
            expect(captureResolutionFailure({ host: "h", username: "u" }).message)
                .toContain("no database name is configured — set 'database', or use 'url'");
            expect(captureResolutionFailure({ host: "h", username: "u", database: "" }).message)
                .toContain("no database name is configured");
        });

        test("a missing or empty username fails the same way", () => {
            expect(captureResolutionFailure({ host: "h", database: "db" }).message)
                .toContain("no username is configured — set 'username', or use 'url'");
            expect(captureResolutionFailure({ host: "h", database: "db", username: "" }).message)
                .toContain("no username is configured");
        });
    });

    describe("honest numeric domains", () => {
        test("ports outside [1, 65535] or non-integers fail naming the value; the bounds themselves pass", () => {
            for (const illegalPort of [0, 65_536, 1.5, Number.NaN])
            {
                const failure = captureResolutionFailure({ ...DISCRETE_BASE, port: illegalPort });

                expect(failure.message).toContain(`the port ${illegalPort} is outside the legal 1-65535 range`);
            }

            expect(resolveWith({ ...DISCRETE_BASE, port: 1 }).port).toBe(1);
            expect(resolveWith({ ...DISCRETE_BASE, port: 65_535 }).port).toBe(65_535);
        });

        test("statementTimeoutMs must be a positive safe integer — it feeds a startup parameter", () => {
            for (const illegalTimeout of [0, -5, 1.5, Number.NaN, 2 ** 53])
            {
                const failure = captureResolutionFailure({ ...DISCRETE_BASE, statementTimeoutMs: illegalTimeout });

                expect(failure.message).toContain(
                    `'statementTimeoutMs' must be a positive integer of milliseconds — received ${illegalTimeout}`
                );
            }

            expect(resolveWith({ ...DISCRETE_BASE, statementTimeoutMs: 30_000 }).statementTimeoutMs).toBe(30_000);
            expect(resolveWith({ ...DISCRETE_BASE, statementTimeoutMs: null }).statementTimeoutMs).toBe(null);
            expect(resolveWith(DISCRETE_BASE).statementTimeoutMs).toBe(null);
        });
    });

    describe("searchPath validation — it feeds session-establishment SQL", () => {
        test("an empty list fails loud — set names, or null for the server default", () => {
            const failure = captureResolutionFailure({ ...DISCRETE_BASE, searchPath: [] });

            expect(failure.message).toContain("'searchPath' is an empty list");
        });

        test("Regression: anything but a list fails loud at resolution — a plain string once passed the entry rule one character at a time, then threw a TypeError at connect", () => {
            for (const illegalSearchPath of ["app", 42, true, { length: 1 }] as never[])
            {
                const failure = captureResolutionFailure({ ...DISCRETE_BASE, searchPath: illegalSearchPath });

                expect(failure.message).toContain("'searchPath' must be a list of schema names");
            }
        });

        test("empty, NUL-carrying and non-string entries all fail the entry rule", () => {
            // "app\x00public" carries U+0000 — the escape keeps this
            // file plain text while probing the real byte.
            const nulEntry = "app\x00public";
            expect(nulEntry.charCodeAt(3)).toBe(0);

            for (const illegalSearchPath of [[""], ["ok", nulEntry], ["ok", 42 as never]])
            {
                const failure = captureResolutionFailure({ ...DISCRETE_BASE, searchPath: illegalSearchPath });

                expect(failure.message).toContain("'searchPath' entries must be non-empty schema names");
            }
        });

        test("a valid list passes through; null and absence both mean the server default", () => {
            expect(resolveWith({ ...DISCRETE_BASE, searchPath: ["app", "public"] }).searchPath)
                .toEqual(["app", "public"]);
            expect(resolveWith({ ...DISCRETE_BASE, searchPath: null }).searchPath).toBe(null);
            expect(resolveWith(DISCRETE_BASE).searchPath).toBe(null);
        });
    });

    describe("applicationName resolution", () => {
        test("null and absence both fall back to the app's own name; an explicit value wins", () => {
            expect(resolveWith({ ...DISCRETE_BASE, applicationName: null }).applicationName).toBe("fallback-app");
            expect(resolveWith(DISCRETE_BASE).applicationName).toBe("fallback-app");
            expect(resolveWith({ ...DISCRETE_BASE, applicationName: "checkout-service" }).applicationName)
                .toBe("checkout-service");
        });
    });

    describe("startup-packet fields reject NUL — on both resolution paths", () => {
        // The startup packet is a flat run of NUL-terminated key/value
        // C-strings: an embedded NUL splits one value into an extra
        // key/value pair, injecting startup parameters the operator
        // never wrote. `database`, `username` and `applicationName` all
        // land in the packet verbatim, so they get the same NUL
        // rejection `searchPath` already had.

        test("a NUL in a discrete database, username or applicationName fails naming the field — never echoing the value", () => {
            // "app\x00evil" carries U+0000 — the escape keeps this file
            // plain text while probing the real byte.
            const nulValue = "app\x00evil";
            expect(nulValue.charCodeAt(3)).toBe(0);

            const databaseFailure = captureResolutionFailure({ ...DISCRETE_BASE, database: nulValue });
            expect(databaseFailure.message).toContain("the database name contains a NUL character");
            expect(databaseFailure.message).not.toContain("evil");

            const usernameFailure = captureResolutionFailure({ ...DISCRETE_BASE, username: nulValue });
            expect(usernameFailure.message).toContain("the username contains a NUL character");

            const applicationNameFailure = captureResolutionFailure({
                ...DISCRETE_BASE,
                applicationName: nulValue,
            });
            expect(applicationNameFailure.message).toContain("the applicationName contains a NUL character");
        });

        test("the FALLBACK application name is validated too — app.name is config-trust, not packet-trust", () => {
            let observedFailure: unknown = null;

            try
            {
                driver.resolveTarget({
                    connectionName: "primary",
                    side: ConnectionSide.Write,
                    configuration: DISCRETE_BASE,
                    fallbackApplicationName: "app\x00evil",
                });
            }
            catch (thrown)
            {
                observedFailure = thrown;
            }

            expect(observedFailure).toBeInstanceOf(ConnectionFailedError);
            expect((observedFailure as ConnectionFailedError).message)
                .toContain("the applicationName contains a NUL character");
        });

        test("a percent-encoded NUL smuggled through a URL is rejected after decoding — the startup-parameter injection vector", () => {
            // Decoded, the database name becomes
            // "db\0options\0-c search_path=evil" — three packet entries
            // where the operator wrote one.
            let observedFailure: unknown = null;

            try
            {
                driver.resolveTarget({
                    connectionName: "primary",
                    side: ConnectionSide.Write,
                    configuration: { url: "postgres://app_user@db.internal:5432/db%00options%00-c%20search_path=evil" },
                    fallbackApplicationName: "fallback-app",
                });
            }
            catch (thrown)
            {
                observedFailure = thrown;
            }

            expect(observedFailure).toBeInstanceOf(ConnectionFailedError);
            expect((observedFailure as ConnectionFailedError).message)
                .toContain("the database name contains a NUL character");
            expect((observedFailure as ConnectionFailedError).message).not.toContain("search_path=evil");
        });

        test("a percent-encoded NUL in the URL username is rejected the same way", () => {
            let observedFailure: unknown = null;

            try
            {
                driver.resolveTarget({
                    connectionName: "primary",
                    side: ConnectionSide.Write,
                    configuration: { url: "postgres://user%00-c@db.internal:5432/app" },
                    fallbackApplicationName: "fallback-app",
                });
            }
            catch (thrown)
            {
                observedFailure = thrown;
            }

            expect(observedFailure).toBeInstanceOf(ConnectionFailedError);
            expect((observedFailure as ConnectionFailedError).message)
                .toContain("the username contains a NUL character");
        });
    });

    describe("connectTimeoutMs threading", () => {
        // The connecting callers (pool acquires, boot-check probes)
        // state the deadline they are already enforcing; the resolver
        // carries it to the target verbatim so the adapter can bound
        // the physical handshake with the same window.

        test("a stated connect deadline lands on the target on both resolution paths", () => {
            const discreteTarget = driver.resolveTarget({
                connectionName: "primary",
                side: ConnectionSide.Write,
                configuration: DISCRETE_BASE,
                fallbackApplicationName: "fallback-app",
                connectTimeoutMs: 10_000,
            });
            expect(discreteTarget.connectTimeoutMs).toBe(10_000);

            const urlTarget = driver.resolveTarget({
                connectionName: "primary",
                side: ConnectionSide.Write,
                configuration: { url: "postgres://user:secret@db.internal:5432/app" },
                fallbackApplicationName: "fallback-app",
                connectTimeoutMs: 3_000,
            });
            expect(urlTarget.connectTimeoutMs).toBe(3_000);
        });

        test("an omitted deadline resolves to null — the config dry-run never connects, so it states none", () => {
            expect(resolveWith(DISCRETE_BASE).connectTimeoutMs).toBe(null);
        });
    });
});
