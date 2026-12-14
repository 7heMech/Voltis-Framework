import { StarterConfigFile } from "#voltis/modules/Config/StarterConfigFile";
import { MailError } from "#voltis/modules/Mail/Errors/MailError";

/**
 * Thrown by `MailFrameworkModule.register` when a required `mail.*` config
 * key is absent at boot. Every app ships `config/mail.ts`, so a missing
 * key means a missing file, and no default stands in for it: an app that
 * lost the file should not quietly send its mail through a mailer it never
 * chose.
 */
export class MailConfigMissingError extends MailError
{
    public static override readonly displayName: string = "MailConfigMissingError";

    public override readonly code = "mail-config-missing" as const;

    public readonly missingKey: string;

    public constructor(missingKey: string, options?: { cause?: unknown })
    {
        super(
            `Required Mail config key '${missingKey}' is not set. The Mail module needs a 'config/mail.ts' file ` +
            "in your app, exporting at least the default mailer's name and the mailers. " +
            StarterConfigFile.whereToFind("mail.ts"),
            options
        );
        this.name = "MailConfigMissingError";
        this.missingKey = missingKey;
    }
}
