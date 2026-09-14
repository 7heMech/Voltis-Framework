/**
 * How an encrypted column carries its plaintext: as text, or as a
 * JSON document serialised before encryption and parsed
 * prototype-safe after decryption.
 */
export const EncryptedPlaintextKind = {
    Text: "text",
    Json: "json",
} as const;

export type EncryptedPlaintextKind = typeof EncryptedPlaintextKind[keyof typeof EncryptedPlaintextKind];

/**
 * The cipher facts an encrypted column carries wherever its value
 * travels — on the column reference, the projection entry and the
 * bind: the Encryption module purpose the column's tokens are bound
 * to, and the plaintext kind. A purpose per column, so a token lifted
 * from one column can never be decrypted as another's.
 */
export type ColumnEncryption = {
    readonly purpose: string;
    readonly plaintextKind: EncryptedPlaintextKind;
};
