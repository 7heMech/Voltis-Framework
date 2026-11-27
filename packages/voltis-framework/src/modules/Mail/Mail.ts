import { getGlobalMailManager, setGlobalMailManager } from "@voltis/modules/Mail/Internal/GlobalMailManagerAccessor";
import type { Mailer } from "@voltis/modules/Mail/Mailer";
import type { MailManager } from "@voltis/modules/Mail/MailManager";
import type { PendingMail } from "@voltis/modules/Mail/PendingMail";
import type { MailRecipients } from "@voltis/modules/Mail/Types/MailRecipients";

/**
 * The static facade over the application's `MailManager`, for code with
 * no constructor to inject it through, such as a route closure:
 *
 *   ```ts
 *   await Mail.to("ops@example.com").send({ subject: "Disk nearly full", text: "web-1 is 91% full." });
 *   await Mail.to(user.email).send(WelcomeMail, { name: user.name });
 *   ```
 *
 * Each method reads the bound manager when it is called, so it reaches
 * the same instance an injected `MailManager` does.
 */
export abstract class Mail
{
    public static readonly displayName: string = "Mail";

    /** Begin a mail to these people, sent through the default mailer. */
    public static to(recipients: MailRecipients): PendingMail
    {
        return getGlobalMailManager().to(recipients);
    }

    /** A mailer by the name `config/mail.ts` declares it under, or the default one. */
    public static mailer(mailerName?: string): Mailer
    {
        return getGlobalMailManager().mailer(mailerName);
    }

    /**
     * Binds the manager the facade reads. The Mail module calls it at
     * boot, and a test may call it to stand a manager of its own in.
     */
    public static bind(manager: MailManager): void
    {
        setGlobalMailManager(manager);
    }

    /** The manager the facade is bound to. */
    public static current(): MailManager
    {
        return getGlobalMailManager();
    }
}
