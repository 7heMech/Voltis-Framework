// This fixture doesn't exercise encryption behaviour; the file exists so
// `EncryptionFrameworkModule.register()` finds the required `encryption.*`
// keys at boot.
export { encryptionConfig } from "@voltis/modules/Testing/Internal/Encryption/EncryptionFixtureDefaults";
