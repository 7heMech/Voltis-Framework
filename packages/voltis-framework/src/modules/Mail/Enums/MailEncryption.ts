/**
 * How a connection to an SMTP server is encrypted:
 *
 * - `StartTls`: the connection is opened plain and upgraded with STARTTLS
 *   before anything else is said (port 587). A server that offers no
 *   STARTTLS is refused, so nothing is ever sent in plain text.
 * - `Tls`: the connection is encrypted from its first byte (port 465).
 * - `None`: no encryption. For a mail server on the same machine, such as
 *   a test server, and never for one reached over a network.
 */
export const MailEncryption = {
    StartTls: "starttls",
    Tls: "tls",
    None: "none",
} as const;

export type MailEncryption = typeof MailEncryption[keyof typeof MailEncryption];
