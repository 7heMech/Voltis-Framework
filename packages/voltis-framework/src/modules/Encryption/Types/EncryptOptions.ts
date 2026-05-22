/**
 * Options accepted by every encrypt method on `Lockbox` and the
 * underlying `EncryptionManager`.
 *
 * **`aad`** — caller-provided Additional Authenticated Data. Bound
 * into the cipher's auth tag without being included in the ciphertext;
 * any tampering with these bytes between encrypt and decrypt fails
 * authentication. Use to context-bind a payload to its surrounding
 * environment (row ID, session ID, user ID, file path) so copying
 * the ciphertext out of that context invalidates it.
 *
 * Optional. When omitted, the framework still binds the payload
 * version and purpose into the auth tag automatically — the user-AAD
 * is added on top of that always-on floor, never replacing it.
 *
 * Whatever AAD bytes were passed at encrypt MUST be passed at
 * decrypt; the cipher rejects mismatches with `TamperedPayloadError`.
 * The framework cannot help if the caller forgets — see the
 * `AAD semantics` section of the encryption module plan.
 */
export type EncryptOptions = {
    readonly aad?: string | Buffer;
};
