// Static facade — primary userland entry point
export { Lockbox } from "@voltis/modules/Encryption/Lockbox";

// Engine — exposed for explicit constructor injection
// (`constructor(private encryption: EncryptionManager)`) when the
// static facade isn't desired. Same instance backs both surfaces,
// so the behaviour is identical regardless of which is used.
export { EncryptionManager } from "@voltis/modules/Encryption/EncryptionManager";

// Helper — mirror of `hash()` / `log()` / `clock()` / `config()`
export { lockbox } from "@voltis/modules/Encryption/Helpers/lockbox";

// Driver contract — extend this to register a custom cipher
// driver. The base class lives in the public surface specifically
// so userland subclasses are first-class citizens of the registry.
export { EncryptionDriver } from "@voltis/modules/Encryption/Drivers/EncryptionDriver";
export type {
    EncryptInput,
    EncryptOutput,
    DecryptInput,
} from "@voltis/modules/Encryption/Drivers/EncryptionDriver";

// Errors — `EncryptionError` is the family base; catching it via
// a single `{ exceptions: [EncryptionError], handler: ... }`
// mapping on `HttpKernel` covers every encryption failure mode.
export { EncryptionError } from "@voltis/modules/Encryption/Errors/EncryptionError";
export { EncryptionConfigMissingError } from "@voltis/modules/Encryption/Errors/EncryptionConfigMissingError";
export { EncryptionConfigInvalidError } from "@voltis/modules/Encryption/Errors/EncryptionConfigInvalidError";
export { EncryptionKeyMissingError } from "@voltis/modules/Encryption/Errors/EncryptionKeyMissingError";
export { InvalidKeyFormatError } from "@voltis/modules/Encryption/Errors/InvalidKeyFormatError";
export { InvalidPayloadError } from "@voltis/modules/Encryption/Errors/InvalidPayloadError";
export { InvalidPurposeError } from "@voltis/modules/Encryption/Errors/InvalidPurposeError";
export { IvCounterSaturatedError } from "@voltis/modules/Encryption/Errors/IvCounterSaturatedError";
export { UnsupportedAlgorithmError } from "@voltis/modules/Encryption/Errors/UnsupportedAlgorithmError";
export { UnsupportedPayloadVersionError } from "@voltis/modules/Encryption/Errors/UnsupportedPayloadVersionError";
export { KeyNotFoundError } from "@voltis/modules/Encryption/Errors/KeyNotFoundError";
export { TamperedPayloadError } from "@voltis/modules/Encryption/Errors/TamperedPayloadError";

// `as const` unions — both the value reference and the type alias
// share the same name (matching `HashAlgorithm`, `HttpMethod`
// precedents), so a single import binds both the enum-style
// accessor and the type annotation.
export { EncryptionAlgorithm } from "@voltis/modules/Encryption/Types/EncryptionAlgorithm";
export { CbcHmacAlgorithm } from "@voltis/modules/Encryption/Types/CbcHmacAlgorithm";

// Option / return / wire-format types
export type { EncryptOptions } from "@voltis/modules/Encryption/Types/EncryptOptions";
export type { DecryptOptions } from "@voltis/modules/Encryption/Types/DecryptOptions";
export type { DecryptionContext } from "@voltis/modules/Encryption/Types/DecryptionContext";
export type { EncryptedPayload } from "@voltis/modules/Encryption/Types/EncryptedPayload";

// Config shape — used for type annotations in `config/encryption.ts`
export type {
    EncryptionConfigShape,
    AesCbcHmacConfig,
} from "@voltis/modules/Encryption/Config/EncryptionConfig";
