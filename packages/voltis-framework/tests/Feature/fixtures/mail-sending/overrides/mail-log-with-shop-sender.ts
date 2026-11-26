// Composed over `minimal-app` as `config/mail.ts`.
import type { MailConfigShape } from "@voltis/modules/Mail/Config/MailConfig";
import { mailConfig as sharedMailConfig } from "@voltis/modules/Testing/Internal/Mail/MailFixtureDefaults";

/**
 * The shared `log` mailer, which writes each mail to the log and sends
 * nothing, with the sender a mail is from when neither the call nor the
 * mail class names one.
 */
export const mailConfig: MailConfigShape = {
    ...sharedMailConfig,
    from: { address: "receipts@shop.example.test", name: "Example Shop" },
};
