/**
 * A row of the app's users table as the Auth module reads one: the
 * app's own columns and the framework's, by property name. The password
 * hash is never among them, since no read that hands a row on selects
 * it.
 */
export type StoredUserRow = Readonly<Record<string, unknown>>;
