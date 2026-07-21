// This fixture doesn't exercise crypto; the `encryption.*` keys just need to be
// present (matching the canonical fixture APP_KEY in `config/app.ts`) so
// EncryptionFrameworkModule passes during the full boot.
export { encryptionConfig } from "@voltis/modules/Testing/Internal/Encryption/EncryptionFixtureDefaults";
