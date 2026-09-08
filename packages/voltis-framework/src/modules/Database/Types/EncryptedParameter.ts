import type { ColumnEncryption } from "@voltis/modules/Database/Types/ColumnEncryption";

/**
 * A bound parameter still holding an encrypted column's PLAINTEXT: its
 * 1-based position and the column's cipher facts. The grammar records
 * one for every such bind it writes, and the execution boundary
 * replaces the plaintext with ciphertext before any driver sees it —
 * a compiled statement is inspectable as written and never sent as
 * written.
 */
export type EncryptedParameter = {
    readonly index: number;
    readonly encryption: ColumnEncryption;
};
