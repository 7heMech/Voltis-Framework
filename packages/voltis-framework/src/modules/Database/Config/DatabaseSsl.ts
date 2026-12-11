import { env } from "#voltis/modules/Config/Helpers/env";
import { DatabaseConfigInvalidError } from "#voltis/modules/Database/Errors/DatabaseConfigInvalidError";
import { DatabaseEnvInvalidError } from "#voltis/modules/Database/Errors/DatabaseEnvInvalidError";
import type { CertificateSource, DatabaseSslConfig } from "#voltis/modules/Database/Config/DatabaseConfig";
import type { SslMode } from "#voltis/modules/Database/Types/SslMode";

/**
 * The one-line TLS wiring for config files: `ssl: DatabaseSsl.fromEnv()`
 * reads the conventional `DB_SSL_*` environment variables (declared in
 * the shipped `env.schema.ts`, where the mode is enum-checked and the
 * material variables reject explicit empty values) and builds the
 * connection's `ssl` setting from them. A hand-written `ssl` block is
 * always equally valid — the helper is convention, not a requirement,
 * and its return value goes through the same boot validation.
 *
 * Additional connections get their own variable family via the prefix:
 * `ssl: DatabaseSsl.fromEnv('ANALYTICS_DB_SSL')` reads
 * `ANALYTICS_DB_SSL_MODE`, `ANALYTICS_DB_SSL_CA`, and so on. Prefixed
 * variables MUST be declared in `env.schema.ts` (mirror the `DB_SSL_*`
 * entries) — `env()` only sees declared variables, so an undeclared
 * family would read as entirely unset.
 *
 * The return distinguishes "said nothing" from "said no": an entirely
 * unset family maps to `undefined` — the `ssl` key is simply absent,
 * so a `url`'s `?sslmode` (the ordinary managed-Postgres shape) still
 * takes effect — while an explicit `DB_SSL_MODE=disable` maps to
 * `false`, the operator's own "no TLS", which outranks the URL like
 * any other explicit `ssl` value. Conflating the two is the defect
 * this contract closes: an unset environment must never become an
 * explicit off that silently downgrades a TLS-requesting URL to
 * plaintext.
 *
 * A TLS setting an operator supplies must take effect, so
 * the two combinations the config tree cannot express fail the boot
 * with `DatabaseEnvInvalidError` instead of silently doing nothing:
 * certificate material set while the mode variable is unset or
 * `disable`, and both the inline-PEM and `*_PATH` form of one material
 * set. The structural rules (material shape, `cert` + `key` travelling
 * together) stay with the boot validator, which runs on the returned
 * value like on any hand-written `ssl` block.
 *
 * Valid only while config files are loading — `env()` throws
 * `EnvAccessError` anywhere else.
 */
export abstract class DatabaseSsl
{
    public static readonly displayName: string = "DatabaseSsl";

    /**
     * Env var names travel through shells, .env files and deploy
     * platforms, so a prefix outside the portable uppercase form would
     * quietly name variables nobody can set — rejected at the call
     * site instead.
     */
    private static readonly LEGAL_PREFIX_PATTERN: RegExp = /^[A-Z][A-Z0-9_]*$/;

    private static readonly MATERIAL_VARIABLE_SUFFIXES: readonly string[] = [
        "_CA",
        "_CA_PATH",
        "_CERT",
        "_CERT_PATH",
        "_KEY",
        "_KEY_PATH",
    ];

    public static fromEnv(variablePrefix: string = "DB_SSL"): DatabaseSslConfig | false | undefined
    {
        DatabaseSsl.rejectMalformedPrefix(variablePrefix);

        const mode = env<SslMode | null>(`${variablePrefix}_MODE`, null);

        if (mode === null || mode === "disable")
        {
            DatabaseSsl.rejectOrphanedMaterial(variablePrefix, mode);

            // Unset is not a decision: `undefined` leaves the `ssl`
            // key absent, so a url's `?sslmode` still takes effect.
            // `disable` IS one: `false` is the explicit off, and
            // outranks the URL like any other explicit `ssl` value.
            return mode === null ? undefined : false;
        }

        const ca = DatabaseSsl.certificateMaterial(`${variablePrefix}_CA`, `${variablePrefix}_CA_PATH`);
        const cert = DatabaseSsl.certificateMaterial(`${variablePrefix}_CERT`, `${variablePrefix}_CERT_PATH`);
        const key = DatabaseSsl.certificateMaterial(`${variablePrefix}_KEY`, `${variablePrefix}_KEY_PATH`);

        return {
            mode: mode,
            ...(ca === null ? {} : { ca: ca }),
            ...(cert === null ? {} : { cert: cert }),
            ...(key === null ? {} : { key: key }),
        };
    }

    private static rejectMalformedPrefix(variablePrefix: string): void
    {
        if (DatabaseSsl.LEGAL_PREFIX_PATTERN.test(variablePrefix))
        {
            return;
        }

        throw new DatabaseConfigInvalidError(
            "ssl (DatabaseSsl.fromEnv variablePrefix)",
            `received ${JSON.stringify(variablePrefix)} — a prefix names environment variables, so it ` +
            `must be uppercase letters, digits and underscores, starting with a letter ` +
            `(e.g. 'ANALYTICS_DB_SSL').`
        );
    }

    /**
     * Certificate material without an encrypting mode is the silent
     * no-op this helper exists to prevent: the material would be
     * dropped on the floor while the operator believes it took effect.
     * The message names exactly the variables that are set.
     */
    private static rejectOrphanedMaterial(variablePrefix: string, mode: "disable" | null): void
    {
        const setVariableNames = DatabaseSsl.MATERIAL_VARIABLE_SUFFIXES
            .map((variableSuffix) => `${variablePrefix}${variableSuffix}`)
            .filter((variableName) => env<string | null>(variableName, null) !== null);

        if (setVariableNames.length === 0)
        {
            return;
        }

        throw new DatabaseEnvInvalidError(
            setVariableNames[0],
            `certificate material (${setVariableNames.join(", ")}) is set while ${variablePrefix}_MODE is ` +
            `${mode === null ? "unset" : "'disable'"} — the material would silently do nothing. ` +
            `Set ${variablePrefix}_MODE to require, verify-ca or verify-full, or remove the material variables.`
        );
    }

    /**
     * One certificate arrives in one form — inline PEM or a file path.
     * Both variables set at once is refused rather than guessed
     * between; the boundary never sniffs content to decide.
     */
    private static certificateMaterial(pemVariable: string, pathVariable: string): CertificateSource | null
    {
        const pem = env<string | null>(pemVariable, null);
        const path = env<string | null>(pathVariable, null);

        if (pem !== null && path !== null)
        {
            throw new DatabaseEnvInvalidError(
                pemVariable,
                `${pemVariable} and ${pathVariable} are both set — they are one certificate in two forms; ` +
                `keep exactly one.`
            );
        }

        if (pem !== null)
        {
            return { pem: pem };
        }

        if (path !== null)
        {
            return { path: path };
        }

        return null;
    }
}
