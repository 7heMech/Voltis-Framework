import { MailError } from "@voltis/modules/Mail/Errors/MailError";

/**
 * Thrown at boot when a `mail.*` value is present but wrong: a default
 * that names no mailer, an unknown driver, a port or a timeout outside its
 * domain, a sender that is not an address. The sibling of
 * `MailConfigMissingError`, which covers absence.
 *
 * The message names the key and what is wrong with it. It never repeats
 * the value, so a password can never reach a log through it.
 */
export class MailConfigInvalidError extends MailError
{
    public static override readonly displayName: string = "MailConfigInvalidError";

    public override readonly code = "mail-config-invalid" as const;

    public readonly configKeyPath: string;

    public constructor(configKeyPath: string, problemDescription: string, options?: { cause?: unknown })
    {
        super(
            `Mail config value '${configKeyPath}' is invalid: ${problemDescription} ` +
            "Fix it in your app's config and reboot.",
            options
        );
        this.name = "MailConfigInvalidError";
        this.configKeyPath = configKeyPath;
    }
}
