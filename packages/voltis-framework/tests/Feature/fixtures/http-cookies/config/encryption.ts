// The cookie crypto path (encrypt / decrypt / sign / verify) runs through the
// Encryption module under the canonical fixture APP_KEY, so the `encryption.*`
// keys must be present and the key must match `config/app.ts`.
export { encryptionConfig } from "#voltis/modules/Testing/Internal/Encryption/EncryptionFixtureDefaults";
