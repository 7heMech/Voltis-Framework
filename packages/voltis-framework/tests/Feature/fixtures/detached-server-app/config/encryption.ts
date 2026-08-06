// This fixture doesn't exercise encryption behaviour; the file exists so
// `EncryptionFrameworkModule.register()` finds the required `encryption.*`
// keys when the detached child boots.
export { encryptionConfig } from "@voltis/modules/Testing/Internal/Encryption/EncryptionFixtureDefaults";
