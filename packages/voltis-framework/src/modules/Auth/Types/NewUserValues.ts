/** What `Auth.createUser()` was given, once every key and value has been judged. */
export type NewUserValues = {
    /** The address, trimmed. */
    readonly emailAddress: string;

    /** The password as it was given, or `null` for an account that is made with none. */
    readonly password: string | null;

    /** The values of the app's own columns, by property name. */
    readonly ownColumnValues: Readonly<Record<string, unknown>>;
};
