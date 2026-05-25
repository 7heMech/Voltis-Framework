/**
 * Internal record for a single root key — one entry per known
 * APP_KEY across current + APP_PREVIOUS_KEYS. Not exported from
 * `main.ts` because no userland code should hold raw key bytes;
 * `KeyManager` is the only path through which derived material is
 * produced.
 *
 *   - `kid` — first 16 hex chars of SHA-256 over the root `ikm`.
 *             Identifies the root APP_KEY across rotations; embedded
 *             in every payload as the lookup key.
 *   - `ikm` — the 32-byte decoded APP_KEY material, used as input
 *             keying material for HKDF derivations.
 *   - `raw` — the original `"base64:..."` form, retained for
 *             diagnostic logging only. Never compared, never hashed,
 *             never derived from at runtime.
 */
export type KeyMaterial = {
    readonly kid: string;
    readonly ikm: Buffer;
    readonly raw: string;
};
