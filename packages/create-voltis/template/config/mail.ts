import { env } from 'voltis/config';
import { Duration } from 'voltis/datetime';
import { Backoff } from 'voltis/job';
import type { MailConfigShape, MailEncryption } from 'voltis/mail';

export const mailConfig: MailConfigShape = {
    /**
     * The mailer a send uses when the call names none: a key of `mailers`
     * below. 'log' writes each mail to the app's log files and sends
     * nothing, so a fresh app needs no mail server. It is for development:
     * set MAIL_MAILER=smtp where mail must be sent.
     *
     * TODO (before launch): where the app runs, set MAIL_MAILER, the mail
     * server's MAIL_ settings, and MAIL_FROM_ADDRESS to an address of your
     * app's own.
     */
    default: env<string>('MAIL_MAILER', 'log'),

    // Who a mail is from when neither the send nor the mail says.
    from: {
        address: env<string>('MAIL_FROM_ADDRESS', 'hello@example.com'),

        // The name shown beside the address. null shows the address alone.
        name: env<string | null>('MAIL_FROM_NAME', null),
    },

    mailers: {
        smtp: {
            driver: 'smtp',
            host: env<string>('MAIL_HOST', '127.0.0.1'),
            port: env<number>('MAIL_PORT', 587),

            // null logs in as nobody, for a mail server that asks for no login.
            username: env<string | null>('MAIL_USERNAME', null),
            password: env<string | null>('MAIL_PASSWORD', null),

            /**
             * How the connection is encrypted. 'starttls' opens the
             * connection and upgrades it before anything else is said (port
             * 587); a server that offers no upgrade is refused. 'tls'
             * encrypts from the first byte (port 465). 'none' is for a mail
             * server on this machine, never for one reached over a network.
             */
            encryption: env<MailEncryption>('MAIL_ENCRYPTION', 'starttls'),

            // How long to wait for the connection to open.
            connectTimeout: Duration.ofSeconds(10),

            // How long to wait for the server's greeting once it has.
            greetingTimeout: Duration.ofSeconds(10),

            /**
             * How long the connection may go with nothing sent or received:
             * a send that waits this long is given up, and with pool on, an
             * open connection that sits unused this long is closed.
             */
            idleTimeout: Duration.ofSeconds(30),

            /**
             * true keeps connections to the mail server open between sends,
             * which is quicker for a queue worker that sends many.
             */
            pool: false,
        },

        log: { driver: 'log' },
    },

    /**
     * What a queued mail gets when neither the call nor its class says
     * otherwise.
     */
    queue: {
        /**
         * The queue connection: a name from config/queue.ts, or null for
         * the default one.
         */
        connection: null,

        /**
         * The queue a mail goes on, or null for the default queue. Any name
         * but 'voltis', the queue the framework keeps for its own jobs.
         */
        queue: null,

        /**
         * One attempt means a queued mail is never sent twice. With more, a
         * mail the server could not be reached for is tried again, and can
         * then arrive twice if a worker is lost just after sending it.
         */
        maxAttempts: 1,

        // How long a mail waits between attempts, when it has more than one.
        backoff: Backoff.fixed(Duration.ofMinutes(1)),
    },

    /**
     * The record of what was sent: one row for each mail's outcome, with
     * its recipients and subject and never its body. It is kept in the
     * database, so it is off until the app has one. To turn it on, set
     * MAIL_HISTORY_ENABLED=true and create the table with
     * `bun voltis mail:install-table`.
     */
    history: {
        enabled: env<boolean>('MAIL_HISTORY_ENABLED', false),

        /**
         * The connection the table is on: a name from config/database.ts,
         * or null for the default connection.
         */
        connection: null,

        // Change the name if your app already has a table called that.
        table: 'mail_history',

        // A row is removed once it is this old.
        retention: Duration.ofDays(30),

        prune: {
            /**
             * The queue connection the hourly removal of old rows runs on:
             * a name from config/queue.ts, or null for the default one.
             */
            queueConnection: null,
        },
    },
};
