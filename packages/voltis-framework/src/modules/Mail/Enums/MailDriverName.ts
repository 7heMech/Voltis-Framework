/**
 * The drivers a mailer in `config/mail.ts` can name:
 *
 * - `Smtp`: hands each mail to an SMTP server.
 * - `Log`: writes each mail to the app's log and sends nothing. For
 *   development.
 */
export const MailDriverName = {
    Smtp: "smtp",
    Log: "log",
} as const;

export type MailDriverName = typeof MailDriverName[keyof typeof MailDriverName];
