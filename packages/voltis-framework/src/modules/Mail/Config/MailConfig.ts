import type { Duration } from "#voltis/modules/DateTime/Duration";
import type { Backoff } from "#voltis/modules/Job/Backoff";
import type { MailEncryption } from "#voltis/modules/Mail/Enums/MailEncryption";

/** Who a mail is from, as `config/mail.ts` writes it. */
export type MailSenderConfig = {
    readonly address: string;

    /** The name shown beside the address. `null` shows the address alone. */
    readonly name?: string | null;
};

/** A mailer that hands each mail to an SMTP server. */
export type SmtpMailerConfig = {
    readonly driver: "smtp";

    readonly host: string;

    /** 587 when it is left out. */
    readonly port?: number;

    /** `null` logs in as nobody, for a server that asks for no login. */
    readonly username?: string | null;

    readonly password?: string | null;

    /** `'starttls'` when it is left out. */
    readonly encryption?: MailEncryption;

    /** How long to wait for the connection to open. */
    readonly connectTimeout?: Duration;

    /** How long to wait for the server's greeting once the connection is open. */
    readonly greetingTimeout?: Duration;

    /** How long the connection may go with nothing sent or received before the send is given up. */
    readonly idleTimeout?: Duration;

    /** `true` keeps connections to the server open between sends. */
    readonly pool?: boolean;
};

/** A mailer that writes each mail to the app's log and sends nothing. */
export type LogMailerConfig = {
    readonly driver: "log";
};

export type MailerConfig = SmtpMailerConfig | LogMailerConfig;

/** What a queued mail gets when neither the call nor its class says. */
export type MailQueueConfig = {
    /** The queue connection: a name from `config/queue.ts`, or `null` for the default one. */
    readonly connection?: string | null;

    /** The queue a mail goes on, or `null` for the default queue. */
    readonly queue?: string | null;

    /** How many attempts a queued mail gets. One means it is never sent twice. */
    readonly maxAttempts?: number;

    /** How long a queued mail waits between attempts, when it has more than one. */
    readonly backoff?: Backoff;
};

/** The record of what was sent, kept in the database. */
export type MailHistoryConfig = {
    readonly enabled?: boolean;

    /** The database connection the table is on: a name from `config/database.ts`, or `null` for the default one. */
    readonly connection?: string | null;

    readonly table?: string;

    /** How long a row is kept. */
    readonly retention?: Duration;

    readonly prune?: {
        /** The queue connection the hourly prune runs on, or `null` for the default one. */
        readonly queueConnection?: string | null;
    };
};

/** The shape of `config/mail.ts`. */
export type MailConfigShape = {
    /** The mailer a send uses when the call names none: a key of `mailers`. */
    readonly default: string;

    /** Who a mail is from when neither the call nor the mail says. */
    readonly from?: MailSenderConfig;

    readonly mailers: Readonly<Record<string, MailerConfig>>;

    readonly queue?: MailQueueConfig;

    readonly history?: MailHistoryConfig;
};
