import { ConnectionFailedError } from "#voltis/modules/Database/Errors/ConnectionFailedError";
import { SslMode } from "#voltis/modules/Database/Types/SslMode";
import type { CertificateSource, DatabaseSslConfig } from "#voltis/modules/Database/Config/DatabaseConfig";
import type { ConnectionOptions } from "node:tls";

/**
 * Maps the libpq-vocabulary `ssl` config onto Node TLS options for
 * the pg client:
 *
 *   require     → encrypt, no certificate verification
 *                 (`rejectUnauthorized: false`) — UNLESS a `ca` is
 *                 configured, in which case the chain is verified
 *                 exactly as under verify-ca. That is libpq's own
 *                 documented behaviour for `sslmode=require` with a
 *                 root CA file present, and it means an operator's
 *                 trust anchor is never silently ignored (Node would
 *                 otherwise accept the `ca` beside
 *                 `rejectUnauthorized: false` and verify nothing).
 *   verify-ca   → verify the chain but NOT the hostname (Node
 *                 verifies hostnames by default, so the identity
 *                 check is explicitly disarmed)
 *   verify-full → verify chain AND hostname
 *
 * Certificate material arrives as an explicit file path or inline
 * PEM, never sniffed. A missing `ca` is legal for the verifying
 * modes — Node then verifies against the system trust store, which
 * is the right behaviour for managed providers on public CAs.
 * `cert` and `key` (mutual TLS) must travel together — validated at
 * boot by `DatabaseConfigValidator`, and re-checked here as defence
 * in depth for targets that never passed boot validation.
 *
 * `disable` never reaches this mapper — the target resolver
 * normalises it (and `ssl: false`) to a null ssl on the target — so
 * seeing it here is an invariant violation and fails loud.
 */
export class PgTlsOptionsMapper
{
    public async buildTlsOptions(
        sslConfiguration: DatabaseSslConfig,
        targetDescription: string
    ): Promise<ConnectionOptions>
    {
        if (sslConfiguration.mode === SslMode.Disable)
        {
            throw new ConnectionFailedError(
                targetDescription,
                `TLS options were requested for sslmode "disable" — plaintext targets must never reach the TLS mapper`
            );
        }

        if ((sslConfiguration.cert === undefined) !== (sslConfiguration.key === undefined))
        {
            throw new ConnectionFailedError(
                targetDescription,
                `a client certificate and its key enable mutual TLS together — 'ssl.cert' and 'ssl.key' must both be set, or neither`
            );
        }

        // libpq's `require` semantics: encrypt without verification —
        // unless a root CA is present, which upgrades it to verify-ca
        // ("verify the certificate in the same way as if verify-ca was
        // specified"). A configured trust anchor is never a no-op.
        const isRequireWithTrustAnchor =
            sslConfiguration.mode === SslMode.Require && sslConfiguration.ca !== undefined;

        const tlsOptions: ConnectionOptions = {
            rejectUnauthorized: sslConfiguration.mode !== SslMode.Require || isRequireWithTrustAnchor,
        };

        if (sslConfiguration.mode === SslMode.VerifyCa || isRequireWithTrustAnchor)
        {
            // Chain verification stays on; the hostname-identity check is
            // disarmed — that is precisely what separates verify-ca from
            // verify-full in libpq's vocabulary.
            tlsOptions.checkServerIdentity = (): undefined => undefined;
        }

        if (sslConfiguration.ca !== undefined)
        {
            tlsOptions.ca = await this.readCertificateMaterial(sslConfiguration.ca, "CA certificate", targetDescription);
        }

        if (sslConfiguration.cert !== undefined && sslConfiguration.key !== undefined)
        {
            tlsOptions.cert = await this.readCertificateMaterial(sslConfiguration.cert, "client certificate", targetDescription);
            tlsOptions.key = await this.readCertificateMaterial(sslConfiguration.key, "client key", targetDescription);
        }

        return tlsOptions;
    }

    private async readCertificateMaterial(
        source: CertificateSource,
        materialLabel: string,
        targetDescription: string
    ): Promise<string>
    {
        if ("pem" in source)
        {
            if (source.pem.length === 0)
            {
                throw new ConnectionFailedError(
                    targetDescription,
                    `the inline PEM for the ${materialLabel} is empty`
                );
            }

            return source.pem;
        }

        let materialText: string;

        try
        {
            materialText = await Bun.file(source.path).text();
        }
        catch (readError)
        {
            throw new ConnectionFailedError(
                targetDescription,
                `could not read the ${materialLabel} file at '${source.path}'`,
                { cause: readError }
            );
        }

        if (materialText.length === 0)
        {
            throw new ConnectionFailedError(
                targetDescription,
                `the ${materialLabel} file at '${source.path}' is empty`
            );
        }

        return materialText;
    }
}
