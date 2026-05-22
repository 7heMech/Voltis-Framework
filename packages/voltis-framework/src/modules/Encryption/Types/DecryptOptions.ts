/**
 * Options accepted by every decrypt method on `Lockbox` and the
 * underlying `EncryptionManager`.
 *
 * **`aad`** — the same bytes that were passed to the encrypt call
 * that produced the payload. The cipher reconstructs the auth tag
 * input over `version || purpose || userAad` and rejects any
 * mismatch with `TamperedPayloadError`.
 *
 * Optional. Omit when the producing encrypt call also omitted it.
 */
export type DecryptOptions = {
    readonly aad?: string | Buffer;
};
