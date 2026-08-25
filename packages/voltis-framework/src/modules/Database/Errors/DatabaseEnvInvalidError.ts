import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";

/**
 * Thrown during config loading when a `DB_SSL_*`-family of environment
 * variables (the conventional prefix, or a caller-chosen one) forms a
 * combination that cannot take effect — certificate material without
 * an encrypting mode variable, or both the inline-PEM and file-path
 * form of one material. The env sibling of
 * `DatabaseConfigInvalidError`: that class covers a wrong value in
 * the config tree and steers to `config/database.ts`; this one covers
 * a wrong combination in the environment and steers to the
 * environment, so neither message misdirects the fix.
 *
 * Failing the boot here — rather than silently ignoring the value —
 * is the contract of `DatabaseSsl.fromEnv()`: a TLS knob an operator
 * sets is a TLS knob that took effect, or the boot says why not.
 */
export class DatabaseEnvInvalidError extends DatabaseError
{
    public static override readonly displayName: string = "DatabaseEnvInvalidError";

    public override readonly code = "database-env-invalid" as const;
    public readonly variableName: string;

    public constructor(variableName: string, problemDescription: string, options?: { cause?: unknown })
    {
        super(
            `Database env value '${variableName}' is invalid: ${problemDescription} ` +
            `Fix it in your environment (.env or the deploy platform) and reboot.`,
            options
        );
        this.name = "DatabaseEnvInvalidError";
        this.variableName = variableName;
    }
}
