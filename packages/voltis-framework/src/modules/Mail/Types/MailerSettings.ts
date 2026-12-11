import type { MailEncryption } from "#voltis/modules/Mail/Enums/MailEncryption";

/** An SMTP mailer's settings, with each default applied and every duration in milliseconds. */
export type SmtpMailerSettings = {
    readonly driver: "smtp";
    readonly host: string;
    readonly port: number;

    /** `null` logs in as nobody. */
    readonly username: string | null;

    readonly password: string | null;
    readonly encryption: MailEncryption;
    readonly connectTimeoutMs: number;
    readonly greetingTimeoutMs: number;
    readonly idleTimeoutMs: number;
    readonly isPooled: boolean;
};

export type LogMailerSettings = {
    readonly driver: "log";
};

/** One mailer of `config/mail.ts`, as the module reads it. */
export type MailerSettings = SmtpMailerSettings | LogMailerSettings;
