import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join as joinPath } from "node:path";
import { tmpdir } from "node:os";

import { ConnectionFailedError } from "@voltis/modules/Database/Errors/ConnectionFailedError";
import { PgTlsOptionsMapper } from "@voltis/modules/Database/Drivers/Postgres/Internal/PgTlsOptionsMapper";
import { SslMode } from "@voltis/modules/Database/Types/SslMode";
import type { DatabaseSslConfig } from "@voltis/modules/Database/Config/DatabaseConfig";

const mapper = new PgTlsOptionsMapper();

const TARGET = "postgres://voltis:***@db.example.test:5432/app_db";

const INLINE_PEM = "-----BEGIN CERTIFICATE-----\nMIIB-fake-material\n-----END CERTIFICATE-----\n";

let temporaryDirectoryPath: string;

beforeEach(async () => {
    temporaryDirectoryPath = await mkdtemp(joinPath(tmpdir(), "voltis-database-tls-"));
});

afterEach(async () => {
    await rm(temporaryDirectoryPath, { recursive: true, force: true });
});

async function writePemFile(fileName: string, contents: string): Promise<string>
{
    const absolutePath = joinPath(temporaryDirectoryPath, fileName);
    await writeFile(absolutePath, contents, "utf-8");

    return absolutePath;
}

async function captureMappingFailure(sslConfiguration: DatabaseSslConfig): Promise<ConnectionFailedError>
{
    try
    {
        await mapper.buildTlsOptions(sslConfiguration, TARGET);
    }
    catch (thrown)
    {
        expect(thrown).toBeInstanceOf(ConnectionFailedError);

        return thrown as ConnectionFailedError;
    }

    throw new Error("expected buildTlsOptions to throw ConnectionFailedError, but it returned options");
}

describe("PgTlsOptionsMapper", () => {
    describe("the libpq mode matrix", () => {
        test("require WITHOUT a ca encrypts without certificate verification", async () => {
            const tlsOptions = await mapper.buildTlsOptions({ mode: SslMode.Require }, TARGET);

            expect(tlsOptions.rejectUnauthorized).toBe(false);
            expect("checkServerIdentity" in tlsOptions).toBe(false);
        });

        test("require WITH a ca upgrades to verify-ca semantics — libpq's own sslmode=require + sslrootcert behaviour, so a trust anchor is never a silent no-op", async () => {
            // Regression: a configured `ca` under `require` used to ride
            // beside rejectUnauthorized: false, which Node accepts and
            // then verifies nothing — the operator supplied a trust
            // anchor and silently got no verification.
            const tlsOptions = await mapper.buildTlsOptions(
                { mode: SslMode.Require, ca: { pem: INLINE_PEM } },
                TARGET
            );

            expect(tlsOptions.rejectUnauthorized).toBe(true);
            expect(tlsOptions.ca).toBe(INLINE_PEM);
            // Chain verification only — the hostname-identity check is
            // disarmed exactly as under verify-ca.
            expect(typeof tlsOptions.checkServerIdentity).toBe("function");
            expect(tlsOptions.checkServerIdentity?.("db.example.test", {} as never)).toBeUndefined();
        });

        test("require with a PATH ca upgrades identically — the source shape does not change the semantics", async () => {
            const caPath = await writePemFile("require-anchor.pem", INLINE_PEM);
            const tlsOptions = await mapper.buildTlsOptions(
                { mode: SslMode.Require, ca: { path: caPath } },
                TARGET
            );

            expect(tlsOptions.rejectUnauthorized).toBe(true);
            expect(tlsOptions.ca).toBe(INLINE_PEM);
            expect(typeof tlsOptions.checkServerIdentity).toBe("function");
        });

        test("verify-ca verifies the chain but disarms the hostname-identity check", async () => {
            const tlsOptions = await mapper.buildTlsOptions({ mode: SslMode.VerifyCa }, TARGET);

            expect(tlsOptions.rejectUnauthorized).toBe(true);
            expect(typeof tlsOptions.checkServerIdentity).toBe("function");
            // The disarmer returns undefined — "no identity error" —
            // which is precisely what separates verify-ca from
            // verify-full in libpq's vocabulary.
            expect(tlsOptions.checkServerIdentity?.("db.example.test", {} as never)).toBeUndefined();
        });

        test("verify-full verifies the chain AND leaves Node's default hostname check armed — no disarmer present", async () => {
            const tlsOptions = await mapper.buildTlsOptions({ mode: SslMode.VerifyFull }, TARGET);

            expect(tlsOptions.rejectUnauthorized).toBe(true);
            expect("checkServerIdentity" in tlsOptions).toBe(false);
        });

        test("disable reaching the mapper is an invariant violation — the resolver normalises plaintext to a null ssl", async () => {
            const failure = await captureMappingFailure({ mode: SslMode.Disable });

            expect(failure.message).toContain("plaintext targets must never reach the TLS mapper");
        });
    });

    describe("certificate material — trust anchors", () => {
        test("no ca on a verifying mode is legal — Node then verifies against the system trust store", async () => {
            const tlsOptions = await mapper.buildTlsOptions({ mode: SslMode.VerifyFull }, TARGET);

            expect("ca" in tlsOptions).toBe(false);
        });

        test("inline PEM is used verbatim", async () => {
            const tlsOptions = await mapper.buildTlsOptions(
                { mode: SslMode.VerifyFull, ca: { pem: INLINE_PEM } },
                TARGET
            );

            expect(tlsOptions.ca).toBe(INLINE_PEM);
        });

        test("an empty inline PEM fails naming the material", async () => {
            const failure = await captureMappingFailure({ mode: SslMode.VerifyFull, ca: { pem: "" } });

            expect(failure.message).toContain("the inline PEM for the CA certificate is empty");
        });

        test("a path source reads the file's contents", async () => {
            const pemPath = await writePemFile("ca.pem", INLINE_PEM);

            const tlsOptions = await mapper.buildTlsOptions(
                { mode: SslMode.VerifyCa, ca: { path: pemPath } },
                TARGET
            );

            expect(tlsOptions.ca).toBe(INLINE_PEM);
        });

        test("an unreadable path fails carrying the path and the underlying cause", async () => {
            const missingPath = joinPath(temporaryDirectoryPath, "does-not-exist.pem");

            const failure = await captureMappingFailure({ mode: SslMode.VerifyCa, ca: { path: missingPath } });

            expect(failure.message).toContain(`could not read the CA certificate file at '${missingPath}'`);
            expect(failure.cause).toBeDefined();
        });

        test("an EMPTY file at the path fails too — silent empty trust material would disable verification", async () => {
            const emptyPath = await writePemFile("empty-ca.pem", "");

            const failure = await captureMappingFailure({ mode: SslMode.VerifyCa, ca: { path: emptyPath } });

            expect(failure.message).toContain(`the CA certificate file at '${emptyPath}' is empty`);
        });
    });

    describe("mutual TLS — cert and key travel together", () => {
        test("cert without key fails naming both fields", async () => {
            const failure = await captureMappingFailure({
                mode: SslMode.VerifyFull,
                cert: { pem: INLINE_PEM },
            });

            expect(failure.message).toContain("'ssl.cert' and 'ssl.key' must both be set, or neither");
        });

        test("key without cert fails the same rule", async () => {
            const failure = await captureMappingFailure({
                mode: SslMode.VerifyFull,
                key: { pem: INLINE_PEM },
            });

            expect(failure.message).toContain("'ssl.cert' and 'ssl.key' must both be set, or neither");
        });

        test("cert and key together land on the options, from mixed sources", async () => {
            const keyPath = await writePemFile("client.key", "-----BEGIN PRIVATE KEY-----\nfake\n-----END PRIVATE KEY-----\n");

            const tlsOptions = await mapper.buildTlsOptions(
                {
                    mode: SslMode.VerifyFull,
                    cert: { pem: INLINE_PEM },
                    key: { path: keyPath },
                },
                TARGET
            );

            expect(tlsOptions.cert).toBe(INLINE_PEM);
            expect(tlsOptions.key).toBe("-----BEGIN PRIVATE KEY-----\nfake\n-----END PRIVATE KEY-----\n");
        });

        test("the per-material labels are distinct — a client-certificate failure names itself, not the CA", async () => {
            const failure = await captureMappingFailure({
                mode: SslMode.VerifyFull,
                cert: { pem: "" },
                key: { pem: INLINE_PEM },
            });

            expect(failure.message).toContain("the inline PEM for the client certificate is empty");
        });
    });
});
