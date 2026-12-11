// Re-exports the canonical fixture encryption config — see
// `#voltis/modules/Testing/Internal/Encryption/EncryptionFixtureDefaults`.
// This fixture does not exercise encryption behaviour; the file
// exists so `EncryptionFrameworkModule.register()` finds the
// required `encryption.*` keys at boot.
export { encryptionConfig } from "#voltis/modules/Testing/Internal/Encryption/EncryptionFixtureDefaults";
