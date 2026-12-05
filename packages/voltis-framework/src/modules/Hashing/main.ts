// Static facades — primary userland entry points
export { Hash } from "@voltis/modules/Hashing/Hash";
export { Hasher } from "@voltis/modules/Hashing/Hasher";

// Engine — exposed for explicit constructor injection
// (`constructor(private hashManager: HashManager)`) when the static
// facade isn't desired. Same instance backs both surfaces, so the
// behaviour is identical regardless of which is used.
export { HashManager } from "@voltis/modules/Hashing/HashManager";

// Helper — mirror of `log()` / `clock()` / `config()`
export { hash } from "@voltis/modules/Hashing/Helpers/hash";

// Driver contract — extend this to register a custom password
// driver. The base class lives in the public surface specifically
// so userland subclasses are first-class citizens of the registry.
export { HashDriver } from "@voltis/modules/Hashing/Drivers/HashDriver";

// Errors — `HashingError` is the family base; catching it via a
// single `{ exceptions: [HashingError], handler: ... }` mapping on
// `HttpKernel` covers every hashing failure mode.
export { HashingError } from "@voltis/modules/Hashing/Errors/HashingError";
export { UnsupportedAlgorithmError } from "@voltis/modules/Hashing/Errors/UnsupportedAlgorithmError";
export { InvalidHashFormatError } from "@voltis/modules/Hashing/Errors/InvalidHashFormatError";
export { HashingConfigMissingError } from "@voltis/modules/Hashing/Errors/HashingConfigMissingError";
export { HashingConfigBelowMinimumError } from "@voltis/modules/Hashing/Errors/HashingConfigBelowMinimumError";
export { HashingConfigInvalidError } from "@voltis/modules/Hashing/Errors/HashingConfigInvalidError";
export { CalibrationFailedError } from "@voltis/modules/Hashing/Errors/CalibrationFailedError";
export { InvalidEncodingError } from "@voltis/modules/Hashing/Errors/InvalidEncodingError";
export { InvalidHashOptionError } from "@voltis/modules/Hashing/Errors/InvalidHashOptionError";
export { MalformedPlaintextError } from "@voltis/modules/Hashing/Errors/MalformedPlaintextError";

// `as const` unions — both the value reference and the type alias
// share the same name (matching the framework's `HttpMethod`
// precedent), so a single import binds both the enum-style accessor
// and the type annotation.
export { HashAlgorithm } from "@voltis/modules/Hashing/Types/HashAlgorithm";
export { DigestAlgorithm } from "@voltis/modules/Hashing/Types/DigestAlgorithm";
export { DigestEncoding } from "@voltis/modules/Hashing/Types/DigestEncoding";
export { Pbkdf2Digest } from "@voltis/modules/Hashing/Types/Pbkdf2Digest";

// Return / option / config types
export type {
    HashInfo,
    Argon2idHashInfo,
    BcryptHashInfo,
    ScryptHashInfo,
    Pbkdf2HashInfo,
} from "@voltis/modules/Hashing/Types/HashInfo";
export type { HasherOptions } from "@voltis/modules/Hashing/Types/HasherOptions";
export type { PasswordHashOptions } from "@voltis/modules/Hashing/Types/PasswordHashOptions";
export type { HmacOptions } from "@voltis/modules/Hashing/Types/HmacOptions";
export type { TokenPair } from "@voltis/modules/Hashing/Types/TokenPair";

// Config shape — used for type annotations in `config/hashing.ts`
export type {
    HashingConfigShape,
    Argon2idConfig,
    BcryptConfig,
    ScryptConfig,
    Pbkdf2Config,
    CalibrationConfig,
} from "@voltis/modules/Hashing/Config/HashingConfig";
