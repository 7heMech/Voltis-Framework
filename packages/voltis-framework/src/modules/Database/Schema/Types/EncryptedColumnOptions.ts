/** What `.encrypted()` takes. */
export type EncryptedColumnOptions = {
    /**
     * The Encryption module purpose the column's tokens are bound to.
     * Omitted ≡ `database.column:<table>.<column>` — bound to the
     * column, so a token moved to another column will not decrypt. That
     * default moves with the column's name: pin the purpose explicitly
     * before renaming a column, or its rows stop decrypting.
     */
    readonly purpose?: string;
};
