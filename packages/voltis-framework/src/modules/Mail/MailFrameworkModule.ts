import { config } from "@voltis/modules/Config/Helpers/config";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import { log } from "@voltis/modules/Logging/Helpers/log";
import type { MailConfigShape } from "@voltis/modules/Mail/Config/MailConfig";
import { MailDriverName } from "@voltis/modules/Mail/Enums/MailDriverName";
import { MailEncryption } from "@voltis/modules/Mail/Enums/MailEncryption";
import { MailConfigMissingError } from "@voltis/modules/Mail/Errors/MailConfigMissingError";
import { setGlobalMailManager } from "@voltis/modules/Mail/Internal/GlobalMailManagerAccessor";
import { MailConfigValidator } from "@voltis/modules/Mail/Internal/MailConfigValidator";
import { MailDispatcher } from "@voltis/modules/Mail/Internal/MailDispatcher";
import { MailManager } from "@voltis/modules/Mail/MailManager";
import { MailSettings } from "@voltis/modules/Mail/MailSettings";
import { FrameworkModule } from "@voltis/modules/System/FrameworkModule";

/**
 * Config keys this module requires at boot, so a missing `config/mail.ts`
 * fails loud rather than quietly sending mail through a mailer the app
 * never chose.
 */
const REQUIRED_MAIL_CONFIG_KEYS: readonly string[] = [
    "mail.default",
    "mail.mailers",
];

/**
 * Wires the Mail module into the framework:
 *
 *   - `register()`  validates the `mail.*` tree, builds the settings and
 *                   the `MailManager`, publishes the slot the `Mail`
 *                   facade reads, and registers the manager for
 *                   injection. Nothing here opens a connection: a
 *                   mailer's driver is built the first time it sends.
 *
 *   - `boot()`      warns, in production, about a default mailer that
 *                   sends nothing and about a mail server reached with no
 *                   encryption.
 *
 *   - `shutdown()`  closes the connections the mailers hold, after which
 *                   a send is refused. The module sits before Database
 *                   and Queue in the framework's module order, which
 *                   shutdown runs in reverse, so the queue has drained by
 *                   then, and a mail a job was still sending has gone.
 */
export class MailFrameworkModule extends FrameworkModule
{
    // Names this module in shutdown diagnostics (a hung hook is reported
    // by displayName), which must survive minification.
    public static readonly displayName: string = "MailFrameworkModule";

    public override register(container: ServiceContainer): void
    {
        for (const requiredKey of REQUIRED_MAIL_CONFIG_KEYS)
        {
            if (config.has(requiredKey) === false)
            {
                throw new MailConfigMissingError(requiredKey);
            }
        }

        const mailConfig = config.getOrFail<MailConfigShape>("mail");

        MailConfigValidator.validate(mailConfig);

        const settings = MailSettings.fromConfig(mailConfig);
        const manager = new MailManager(settings, new MailDispatcher(container, settings));

        setGlobalMailManager(manager);

        // The container only uses this class as a lookup token and never
        // calls `new` on it; the cast bridges the strict variance on the
        // constructor signature.
        container.registerFrameworkSingleton(
            MailManager as unknown as ServiceConstructor<MailManager>,
            manager,
            "MailManager"
        );
    }

    public override boot(_container: ServiceContainer): void
    {
        if (config<string>("app.environment", "development") !== "production")
        {
            return;
        }

        MailFrameworkModule.warnOfUnsafeProductionSettings(
            MailSettings.fromConfig(config.getOrFail<MailConfigShape>("mail"))
        );
    }

    public override async shutdown(container: ServiceContainer): Promise<void>
    {
        // Reached through the container this hook is given, never a
        // field: one instance of this module serves every boot in the
        // process.
        if (container.has(MailManager as unknown as ServiceConstructor<MailManager>) === false)
        {
            return;
        }

        await (await container.resolve(MailManager as unknown as ServiceConstructor<MailManager>)).close();
    }

    /**
     * Two settings that suit development and are a mistake in production:
     * a default mailer that only writes to the log, so no mail leaves the
     * server, and a mail server reached with no encryption, so mail and
     * the login cross the network in plain text.
     */
    private static warnOfUnsafeProductionSettings(settings: MailSettings): void
    {
        if (settings.mailers.get(settings.defaultMailerName)?.driver === MailDriverName.Log)
        {
            log().channel("Mail").warn(
                `The default mailer, '${settings.defaultMailerName}', uses the 'log' driver, so no mail leaves this ` +
                "server: each one is written to the log, with its links. Set MAIL_MAILER to a mailer that sends."
            );
        }

        for (const [mailerName, mailerSettings] of settings.mailers)
        {
            if (mailerSettings.driver === MailDriverName.Smtp && mailerSettings.encryption === MailEncryption.None)
            {
                log().channel("Mail").warn(
                    `The mailer '${mailerName}' reaches its mail server with no encryption (encryption: 'none'), so ` +
                    "mail and the login cross the network in plain text. Use 'starttls' or 'tls'."
                );
            }
        }
    }
}
