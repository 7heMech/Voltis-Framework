import type { MailDriver } from "#voltis/modules/Mail/Drivers/Contracts/MailDriver";
import { LogMailDriver } from "#voltis/modules/Mail/Drivers/Log/LogMailDriver";
import { SmtpMailDriver } from "#voltis/modules/Mail/Drivers/Smtp/SmtpMailDriver";
import type { MailerSettings } from "#voltis/modules/Mail/Types/MailerSettings";

/**
 * Builds the driver a mailer's settings name. The one place that knows
 * which drivers there are, so a new one is added here and nowhere else.
 */
export class MailDriverFactory
{
    public static readonly displayName: string = "MailDriverFactory";

    public static create(mailerName: string, mailerSettings: MailerSettings): MailDriver
    {
        if (mailerSettings.driver === "log")
        {
            return new LogMailDriver(mailerName);
        }

        return new SmtpMailDriver(mailerName, mailerSettings);
    }
}
