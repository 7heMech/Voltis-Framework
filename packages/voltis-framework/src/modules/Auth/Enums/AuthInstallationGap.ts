/**
 * One thing signing in needs that an app does not have yet, as an
 * entry of `Auth.installationStatus()` names it:
 *
 * - `DatabaseNotConfigured`: `config/database.ts` names no default
 *   connection, so the app has no database. An app that keeps sessions
 *   needs one to boot at all, so this entry is only ever answered
 *   beside `SessionsDisabled`.
 * - `DatabaseUnreachable`: the database could not be reached. The
 *   reason is in the server's log.
 * - `AuthNotConfigured`: no module has named the app's users table
 *   with `Auth.configure()`.
 * - `SessionsDisabled`: `config/session.ts` turns sessions off, and a
 *   signed-in user is kept in one.
 * - `SessionsTable`: the session table is missing, or is not the table
 *   `session:install-table` creates.
 * - `UsersTable`: the users table is missing, or lacks a column the
 *   framework reads and writes.
 * - `UsersTableColumns`: the users table lacks a column of the app's
 *   own, which its declaration has and `auth:install-tables` does not
 *   create.
 * - `TokenTables`: one of the three tables of links and codes is
 *   missing, or is not the table `auth:install-tables` creates.
 * - `MailSender`: the app sends auth emails, and `config/mail.ts` names
 *   no default sender for them.
 */
export const AuthInstallationGap = {
    DatabaseNotConfigured: "database-not-configured",
    DatabaseUnreachable: "database-unreachable",
    AuthNotConfigured: "auth-not-configured",
    SessionsDisabled: "sessions-disabled",
    SessionsTable: "sessions-table",
    UsersTable: "users-table",
    UsersTableColumns: "users-table-columns",
    TokenTables: "token-tables",
    MailSender: "mail-sender",
} as const;

export type AuthInstallationGap = typeof AuthInstallationGap[keyof typeof AuthInstallationGap];
