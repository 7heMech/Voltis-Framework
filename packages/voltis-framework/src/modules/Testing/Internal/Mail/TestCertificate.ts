import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";

/** What a certificate is made for; every option has a default. */
export type TestCertificateOptions = {
    /**
     * The host names the certificate is issued for, in place of
     * `localhost` and `127.0.0.1`, for a case about a certificate issued
     * for another server. When given, the certificate names these host
     * names alone and no IP address, and its common name is the first.
     */
    readonly dnsNames?: readonly string[];
};

/**
 * A self-signed certificate and its private key, made for one test run
 * with `openssl`, for a local mail server to encrypt with and a driver to
 * trust. By default it names `localhost` and `127.0.0.1`, so a check of
 * the server's name passes for either; `create({ dnsNames })` issues it
 * for other names instead. Nothing is committed: the key is made in a
 * temporary folder, read into memory, and the folder removed before
 * `create()` returns.
 */
export class TestCertificate
{
    public static readonly displayName: string = "TestCertificate";

    /** How many days the certificate is valid for, counted from when it is made. */
    public static readonly VALID_FOR_DAYS: number = 1;

    /**
     * A host name `openssl` is given as it is: letters, digits, hyphens
     * and dots, starting and ending with a letter or a digit, so no name
     * can carry a character `-subj` or `-addext` reads as a separator,
     * such as a slash or a comma.
     */
    private static readonly HOST_NAME_PATTERN: RegExp = /^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/;

    private constructor(
        public readonly certificatePem: string,
        public readonly privateKeyPem: string
    ) {}

    /**
     * Makes a fresh certificate and key. Throws when `options.dnsNames` is
     * empty or holds a name that is not a plain host name, before
     * `openssl` is run; throws, naming `openssl`, when the command cannot
     * be found on the `PATH`, and with what `openssl` wrote when it fails.
     */
    public static async create(options: TestCertificateOptions = {}): Promise<TestCertificate>
    {
        const subjectArguments = TestCertificate.subjectArgumentsFor(options);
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

            await TestCertificate.runOpenssl(opensslPath, certificatePath, privateKeyPath, subjectArguments);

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

    /**
     * The `-subj` and `-addext` arguments naming who the certificate is
     * issued for: `localhost` and `127.0.0.1` by default, or each of
     * `options.dnsNames` alone, checked first.
     */
    private static subjectArgumentsFor(options: TestCertificateOptions): readonly string[]
    {
        if (options.dnsNames === undefined)
        {
            return ["-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1"];
        }

        const [commonName] = options.dnsNames;

        if (commonName === undefined)
        {
            throw new Error("TestCertificate.create() was given an empty dnsNames: name at least one host the certificate is issued for.");
        }

        for (const dnsName of options.dnsNames)
        {
            if (TestCertificate.HOST_NAME_PATTERN.test(dnsName) === false)
            {
                throw new Error(
                    `TestCertificate.create() was given the host name ${JSON.stringify(dnsName)}, which is not letters, digits, ` +
                    "hyphens and dots, starting and ending with a letter or a digit."
                );
            }
        }

        return [
            "-subj", `/CN=${commonName}`,
            "-addext", `subjectAltName=${options.dnsNames.map((dnsName) => `DNS:${dnsName}`).join(",")}`,
        ];
    }

    private static async runOpenssl(
        opensslPath: string,
        certificatePath: string,
        privateKeyPath: string,
        subjectArguments: readonly string[]
    ): Promise<void>
    {
        const opensslProcess = Bun.spawn(
            [
                opensslPath, "req", "-x509",
                "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1",
                "-nodes",
                "-keyout", privateKeyPath,
                "-out", certificatePath,
                "-days", String(TestCertificate.VALID_FOR_DAYS),
                ...subjectArguments,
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
