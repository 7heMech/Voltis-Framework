import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";

/**
 * A self-signed certificate and its private key, made for one test run
 * with `openssl`, for a local mail server to encrypt with and a driver to
 * trust. It names `localhost` and `127.0.0.1`, so a check of the
 * server's name passes for either. Nothing is committed: the key is made
 * in a temporary folder, read into memory, and the folder removed before
 * `create()` returns.
 */
export class TestCertificate
{
    public static readonly displayName: string = "TestCertificate";

    /** How many days the certificate is valid for, counted from when it is made. */
    public static readonly VALID_FOR_DAYS: number = 1;

    private constructor(
        public readonly certificatePem: string,
        public readonly privateKeyPem: string
    ) {}

    /**
     * Makes a fresh certificate and key. Throws, naming `openssl`, when the
     * command cannot be found on the `PATH`, and with what `openssl`
     * wrote when it fails.
     */
    public static async create(): Promise<TestCertificate>
    {
        const opensslPath = Bun.which("openssl");

        if (opensslPath === null)
        {
            throw new Error(
                "TestCertificate needs the openssl command, and it is not on the PATH. Install OpenSSL " +
                "(the dev container and macOS both ship it) to run the mail tests that use TLS."
            );
        }

        const folder = await mkdtemp(joinPath(tmpdir(), "voltis-mail-certificate-"));

        try
        {
            const certificatePath = joinPath(folder, "certificate.pem");
            const privateKeyPath = joinPath(folder, "private-key.pem");

            await TestCertificate.runOpenssl(opensslPath, certificatePath, privateKeyPath);

            return new TestCertificate(
                await readFile(certificatePath, "utf-8"),
                await readFile(privateKeyPath, "utf-8")
            );
        }
        finally
        {
            await rm(folder, { recursive: true, force: true });
        }
    }

    private static async runOpenssl(opensslPath: string, certificatePath: string, privateKeyPath: string): Promise<void>
    {
        const opensslProcess = Bun.spawn(
            [
                opensslPath, "req", "-x509",
                "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1",
                "-nodes",
                "-keyout", privateKeyPath,
                "-out", certificatePath,
                "-days", String(TestCertificate.VALID_FOR_DAYS),
                "-subj", "/CN=localhost",
                "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1",
            ],
            { stdin: "ignore", stdout: "ignore", stderr: "pipe" }
        );
        const [exitCode, standardError] = await Promise.all([
            opensslProcess.exited,
            new Response(opensslProcess.stderr).text(),
        ]);

        if (exitCode !== 0)
        {
            throw new Error(`openssl could not make the test certificate (exit code ${exitCode}): ${standardError.trim()}`);
        }
    }
}
