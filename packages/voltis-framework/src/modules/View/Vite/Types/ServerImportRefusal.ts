/**
 * Why `BrowserImportGuard` refused an import: what the imported path,
 * or the file it reached, is, as its message names it, and the
 * sentences that end the message, naming the rule the import broke.
 */
export type ServerImportRefusal = {
    readonly description: string;

    /** The rule the import broke, as the message's last sentences, or none when the description says it all. */
    readonly ruleSentences: readonly string[];
};
