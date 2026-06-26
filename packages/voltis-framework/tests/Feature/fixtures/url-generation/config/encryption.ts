// The UrlSigner derives its signing key from the Encryption module, so a
// well-formed `encryption.*` namespace is genuinely required here — re-export
// the canonical fixture defaults so EncryptionFrameworkModule.register() finds
// them at boot.
export { encryptionConfig } from "@voltis/modules/Testing/Internal/Encryption/EncryptionFixtureDefaults";
