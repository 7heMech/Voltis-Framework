/**
 * A write to the users table, once the transaction gate has judged the
 * transactions around the call: made now, when none is open, or made
 * inside the one transaction open on the table's connection. It is how
 * the call runs what must follow the write, such as its event, only
 * once the write stands.
 */
export type UsersTableWrite = {
    /**
     * Whether the write is made inside a transaction that is already
     * open around the call. When it is not, a write of several
     * statements opens a transaction of its own.
     */
    readonly joinsOpenTransaction: boolean;

    /**
     * Runs `work` once the write stands: at once when no transaction is
     * open, and after the COMMIT when the write joined one, whose
     * rollback drops the work with the write.
     */
    readonly runOnceWriteStands: (work: () => Promise<void>) => Promise<void>;
};
