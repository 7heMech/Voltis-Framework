import type { DigestAlgorithm } from "#voltis/modules/Hashing/Types/DigestAlgorithm";
import type { DigestEncoding } from "#voltis/modules/Hashing/Types/DigestEncoding";

/**
 * Options accepted by `Hasher.digest(...)` and the per-algorithm
 * shorthand methods (`Hasher.sha256`, etc.). Both fields are optional —
 * `algorithm` defaults to `sha256` on the generic `digest()` call and
 * is fixed on the shorthand methods; `encoding` defaults to `hex`.
 */
export type HasherOptions = {
    readonly algorithm?: DigestAlgorithm;
    readonly encoding?: DigestEncoding;
};
