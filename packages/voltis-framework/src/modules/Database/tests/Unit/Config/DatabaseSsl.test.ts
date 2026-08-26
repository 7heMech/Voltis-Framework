import { afterEach, describe, expect, test } from "bun:test";

import { DatabaseConfigInvalidError } from "@voltis/modules/Database/Errors/DatabaseConfigInvalidError";
import { DatabaseEnvInvalidError } from "@voltis/modules/Database/Errors/DatabaseEnvInvalidError";
import { DatabaseSsl } from "@voltis/modules/Database/Config/DatabaseSsl";
import { EnvAccessError } from "@voltis/modules/Config/EnvAccessError";
import {
    endConfigFileLoadingPhase,
    resetGlobalConfigState,
    setGlobalValidatedEnv,
    startConfigFileLoadingPhase,
} from "@voltis/modules/Config/GlobalConfigAccessor";
import type { DatabaseSslConfig } from "@voltis/modules/Database/Config/DatabaseConfig";

/**
 * Runs `fromEnv()` inside a real config-loading window over the given
 * validated env — the same gate a `config/database.ts` call runs
 * behind, so the phase contract is exercised, not bypassed.
 */
function fromEnvWith(
    validatedEnv: Record<string, unknown>,
    variablePrefix?: string
): DatabaseSslConfig | false | undefined
{
    setGlobalValidatedEnv(validatedEnv);
    startConfigFileLoadingPhase();

    try
    {
        return variablePrefix === undefined ? DatabaseSsl.fromEnv() : DatabaseSsl.fromEnv(variablePrefix);
    }
    finally
    {
        endConfigFileLoadingPhase();
    }
}

function captureFromEnvFailure(validatedEnv: Record<string, unknown>, variablePrefix?: string): unknown
{
    try
    {
        fromEnvWith(validatedEnv, variablePrefix);
    }
    catch (thrown)
    {
        return thrown;
    }

    throw new Error("expected fromEnv() to throw, but it returned");
}

afterEach(() => {
    resetGlobalConfigState();
});

describe("DatabaseSsl.fromEnv()", () => {
    describe("the honest mappings", () => {
        test("nothing set → undefined: an unset family said NOTHING, so a url's ?sslmode still decides", () => {
            // Regression: an entirely unset family once mapped to
            // `false` — an EXPLICIT off downstream, where any
            // non-undefined `ssl` outranks the URL. The ordinary
            // managed-Postgres shape (DB_URL pasted with
            // ?sslmode=require, DB_SSL_MODE never touched) then
            // resolved to a PLAINTEXT target, carrying credentials and
            // rows in the clear against any server that allows it.
            expect(fromEnvWith({})).toBeUndefined();
        });

        test("a bare encrypting mode maps alone — no material keys appear", () => {
            expect(fromEnvWith({ DB_SSL_MODE: "require" })).toEqual({ mode: "require" });
        });

        test("an explicit 'disable' → false: the operator's own no, distinct from an unset family's undefined", () => {
            // `false` is the one value where TLS-off outranks a url's
            // ?sslmode — legitimately, because the operator actually
            // said it.
            expect(fromEnvWith({ DB_SSL_MODE: "disable" })).toBe(false);
        });

        test("CA material maps to its declared form — path stays a path, pem stays a pem", () => {
            expect(fromEnvWith({ DB_SSL_MODE: "verify-full", DB_SSL_CA_PATH: "/etc/ssl/rds-ca.pem" })).toEqual({
                mode: "verify-full",
                ca: { path: "/etc/ssl/rds-ca.pem" },
            });

            expect(fromEnvWith({ DB_SSL_MODE: "verify-ca", DB_SSL_CA: "-----BEGIN CERTIFICATE-----" })).toEqual({
                mode: "verify-ca",
                ca: { pem: "-----BEGIN CERTIFICATE-----" },
            });
        });

        test("full mutual TLS carries every material in its own form", () => {
            expect(
                fromEnvWith({
                    DB_SSL_MODE: "verify-full",
                    DB_SSL_CA_PATH: "/etc/ssl/ca.pem",
                    DB_SSL_CERT_PATH: "/etc/ssl/client-cert.pem",
                    DB_SSL_KEY: "-----BEGIN PRIVATE KEY-----",
                })
            ).toEqual({
                mode: "verify-full",
                ca: { path: "/etc/ssl/ca.pem" },
                cert: { path: "/etc/ssl/client-cert.pem" },
                key: { pem: "-----BEGIN PRIVATE KEY-----" },
            });
        });
    });

    describe("the fail-loud combinations", () => {
        test("material without a mode is refused — the message names exactly the variables that are set", () => {
            const failure = captureFromEnvFailure({
                DB_SSL_CA_PATH: "/etc/ssl/ca.pem",
                DB_SSL_KEY: "-----BEGIN PRIVATE KEY-----",
            });

            expect(failure).toBeInstanceOf(DatabaseEnvInvalidError);
            expect((failure as DatabaseEnvInvalidError).variableName).toBe("DB_SSL_CA_PATH");
            expect((failure as DatabaseEnvInvalidError).message).toContain(
                "certificate material (DB_SSL_CA_PATH, DB_SSL_KEY) is set while DB_SSL_MODE is unset"
            );
            expect((failure as DatabaseEnvInvalidError).message).toContain("would silently do nothing");
        });

        test("material under an explicit 'disable' is refused too — disabling TLS while supplying certificates is a contradiction", () => {
            const failure = captureFromEnvFailure({
                DB_SSL_MODE: "disable",
                DB_SSL_CA: "-----BEGIN CERTIFICATE-----",
            });

            expect(failure).toBeInstanceOf(DatabaseEnvInvalidError);
            expect((failure as DatabaseEnvInvalidError).message).toContain(
                "certificate material (DB_SSL_CA) is set while DB_SSL_MODE is 'disable'"
            );
        });

        test("both forms of one material are refused — never guessed between", () => {
            const failure = captureFromEnvFailure({
                DB_SSL_MODE: "verify-full",
                DB_SSL_CA: "-----BEGIN CERTIFICATE-----",
                DB_SSL_CA_PATH: "/etc/ssl/ca.pem",
            });

            expect(failure).toBeInstanceOf(DatabaseEnvInvalidError);
            expect((failure as DatabaseEnvInvalidError).variableName).toBe("DB_SSL_CA");
            expect((failure as DatabaseEnvInvalidError).message).toContain(
                "DB_SSL_CA and DB_SSL_CA_PATH are both set"
            );
            expect((failure as DatabaseEnvInvalidError).message).toContain("keep exactly one");
        });

        test("with no mode, the missing mode outranks a both-forms conflict — the rejection comes from the orphaned-material check", () => {
            // Both problems exist at once; the primary one (no
            // encrypting mode at all) must win, or the operator fixes
            // the both-forms message and hits a second boot failure.
            const failure = captureFromEnvFailure({
                DB_SSL_CA: "-----BEGIN CERTIFICATE-----",
                DB_SSL_CA_PATH: "/etc/ssl/ca.pem",
            });

            expect(failure).toBeInstanceOf(DatabaseEnvInvalidError);
            expect((failure as DatabaseEnvInvalidError).message).toContain(
                "certificate material (DB_SSL_CA, DB_SSL_CA_PATH) is set while DB_SSL_MODE is unset"
            );
        });
    });

    describe("custom variable prefixes — one family per connection", () => {
        test("a prefixed family maps exactly like the default one", () => {
            expect(
                fromEnvWith(
                    { ANALYTICS_DB_SSL_MODE: "verify-full", ANALYTICS_DB_SSL_CA_PATH: "/etc/ssl/analytics-ca.pem" },
                    "ANALYTICS_DB_SSL"
                )
            ).toEqual({
                mode: "verify-full",
                ca: { path: "/etc/ssl/analytics-ca.pem" },
            });
        });

        test("families are isolated — the default prefix never reads another family's variables", () => {
            // Two connections, two families: analytics TLS being fully
            // configured must not leak into the default DB_SSL family,
            // which stays exactly what it is — unset, i.e. undefined.
            expect(
                fromEnvWith({ ANALYTICS_DB_SSL_MODE: "require", ANALYTICS_DB_SSL_CA_PATH: "/etc/ssl/ca.pem" })
            ).toBeUndefined();
        });

        test("the fail-loud refusals name the PREFIXED variables — the operator fixes the family that is actually wrong", () => {
            const orphanFailure = captureFromEnvFailure(
                { ANALYTICS_DB_SSL_CA_PATH: "/etc/ssl/ca.pem" },
                "ANALYTICS_DB_SSL"
            );

            expect(orphanFailure).toBeInstanceOf(DatabaseEnvInvalidError);
            expect((orphanFailure as DatabaseEnvInvalidError).variableName).toBe("ANALYTICS_DB_SSL_CA_PATH");
            expect((orphanFailure as DatabaseEnvInvalidError).message).toContain(
                "certificate material (ANALYTICS_DB_SSL_CA_PATH) is set while ANALYTICS_DB_SSL_MODE is unset"
            );

            const bothFormsFailure = captureFromEnvFailure(
                {
                    ANALYTICS_DB_SSL_MODE: "verify-ca",
                    ANALYTICS_DB_SSL_CA: "-----BEGIN CERTIFICATE-----",
                    ANALYTICS_DB_SSL_CA_PATH: "/etc/ssl/ca.pem",
                },
                "ANALYTICS_DB_SSL"
            );

            expect(bothFormsFailure).toBeInstanceOf(DatabaseEnvInvalidError);
            expect((bothFormsFailure as DatabaseEnvInvalidError).message).toContain(
                "ANALYTICS_DB_SSL_CA and ANALYTICS_DB_SSL_CA_PATH are both set"
            );
        });

        test("a prefix that cannot name environment variables is refused at the call site — never a silent read of nothing", () => {
            // A malformed prefix would read variables nobody can set,
            // making every setting under it a silent no-op — the exact
            // failure family this helper exists to close.
            for (const malformedPrefix of ["", "db_ssl", "9DB_SSL", "DB SSL"])
            {
                const failure = captureFromEnvFailure({ DB_SSL_MODE: "require" }, malformedPrefix);

                expect(failure).toBeInstanceOf(DatabaseConfigInvalidError);
                expect((failure as DatabaseConfigInvalidError).message).toContain(
                    "a prefix names environment variables"
                );
                expect((failure as DatabaseConfigInvalidError).message).toContain(JSON.stringify(malformedPrefix));
            }
        });
    });

    describe("the config-phase gate", () => {
        test("outside a config-loading window fromEnv() throws EnvAccessError — the helper is for config files only", () => {
            setGlobalValidatedEnv({ DB_SSL_MODE: "require" });

            expect(() => DatabaseSsl.fromEnv()).toThrow(EnvAccessError);
        });
    });
});
