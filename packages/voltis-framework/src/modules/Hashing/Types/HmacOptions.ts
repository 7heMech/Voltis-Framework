import type { DigestAlgorithm } from "@voltis/modules/Hashing/Types/DigestAlgorithm";
import type { DigestEncoding } from "@voltis/modules/Hashing/Types/DigestEncoding";

/**
 * Options accepted by `Hasher.hmac(...)` and `Hasher.verifyHmac(...)`.
 * `algorithm` defaults to `sha256` (the standard for HMAC in modern
 * protocols); `encoding` defaults to `hex`.
 *
 * MD5 and SHA-1 are permitted at the type level for compatibility with
 * legacy protocols (some older webhook providers still sign with
 * HMAC-SHA1), but trigger the same one-shot legacy warning as the
 * direct digest APIs.
 */
export type HmacOptions = {
    readonly algorithm?: DigestAlgorithm;
    readonly encoding?: DigestEncoding;
};
