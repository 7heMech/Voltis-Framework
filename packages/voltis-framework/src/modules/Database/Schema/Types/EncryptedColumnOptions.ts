/** What `.encrypted()` takes. */
export type EncryptedColumnOptions = {
    /**
     * The Encryption module purpose the column's tokens are bound to.
     * Omitted ≡ `database.column:<table>.<column>`, or
     * `database.column:<schema>.<table>.<column>` for a table declared
     * under a schema — bound to the column, so a token moved to another
     * column, or to the same table name in another schema, will not
     * decrypt. That default moves with the names it is built from: pin
     * the purpose explicitly before renaming a column, a table or a
     * schema, or its rows stop decrypting.
     */
    readonly purpose?: string;
};
