import { afterEach, describe, expect, test } from "bun:test";
import { createPrivateKey, X509Certificate } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";

import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { TestCertificate } from "@voltis/modules/Testing/Internal/Mail/TestCertificate";

/**
 * The throwaway certificate the mail live tier encrypts with: made by
 * `openssl` for one run, valid for the two names a local server is
 * reached by, matching its own key, and refused with a message naming
 * `openssl` when the command is missing.
 *
 * Runs only under the open gate (`bun run test:mail:live`), as every
 * test of the local mail server does.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);

const TEST_CERTIFICATE_PATH: string = fileURLToPath(new URL("../../../Testing/Internal/Mail/TestCertificate.ts", import.meta.url));

const ONE_DAY_MS: number = 24 * 60 * 60 * 1000;

const emptyFolders: string[] = [];

afterEach(() =>
{
    for (const emptyFolder of emptyFolders.splice(0))
    {
        rmSync(emptyFolder, { recursive: true, force: true });
    }
});

describe("TestCertificate", () =>
{
    liveTest("makes a certificate for localhost and 127.0.0.1, valid for about a day, whose private key matches it", async () =>
    {
        const certificate = await TestCertificate.create();
        const parsed = new X509Certificate(certificate.certificatePem);
        const validForMs = Date.parse(parsed.validTo) - Date.now();

        expect(certificate.certificatePem.startsWith("-----BEGIN CERTIFICATE-----")).toBe(true);
        expect(certificate.privateKeyPem).toContain("PRIVATE KEY-----");
        expect(parsed.checkHost("localhost")).toBe("localhost");
        expect(parsed.checkIP("127.0.0.1")).toBe("127.0.0.1");
        expect(parsed.checkHost("example.test")).toBeUndefined();
        expect(parsed.checkPrivateKey(createPrivateKey(certificate.privateKeyPem))).toBe(true);
        expect(validForMs).toBeGreaterThan(ONE_DAY_MS - 60_000);
        expect(validForMs).toBeLessThanOrEqual(ONE_DAY_MS + 60_000);
    });

    liveTest("each call makes a new key, so no two runs share one", async () =>
    {
        const [first, second] = await Promise.all([TestCertificate.create(), TestCertificate.create()]);

        expect(first.privateKeyPem).not.toBe(second.privateKeyPem);
        expect(first.certificatePem).not.toBe(second.certificatePem);
    });

    liveTest("with no openssl on the PATH, create() fails with a message naming openssl and how to get it", async () =>
    {
        const emptyFolder = mkdtempSync(joinPath(tmpdir(), "voltis-mail-no-openssl-"));

        emptyFolders.push(emptyFolder);

        // A process of its own, since the PATH it searches is the process's.
        const childProcess = Bun.spawn(
            [
                process.execPath,
                "-e",
                `const { TestCertificate } = await import(${JSON.stringify(TEST_CERTIFICATE_PATH)});` +
                "await TestCertificate.create().then(() => console.log('made'), (error) => console.log(error.message));",
            ],
            { env: { PATH: emptyFolder }, stdin: "ignore", stdout: "pipe", stderr: "pipe" }
        );
        const [exitCode, standardOutput] = await Promise.all([childProcess.exited, new Response(childProcess.stdout).text()]);

        expect(exitCode).toBe(0);
        expect(standardOutput).toContain("TestCertificate needs the openssl command, and it is not on the PATH.");
        expect(standardOutput).not.toContain("made");
    });
});
