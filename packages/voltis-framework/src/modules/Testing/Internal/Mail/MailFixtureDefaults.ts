import type { MailConfigShape } from "#voltis/modules/Mail/Config/MailConfig";

/**
 * Canonical `mail.*` config payload for framework test fixtures.
 *
 * `MailFrameworkModule.register()` requires `mail.default` and
 * `mail.mailers` to be present in the global config tree, so any fixture
 * that drives `Application.boot()` end-to-end must ship a `config/mail.ts`
 * file. Most fixtures send no mail at all; they just need the keys present
 * so the boot check passes. The one mailer here writes to the log, so a
 * fixture that does send reaches no mail server.
 *
 * Re-export this from each fixture's `config/mail.ts`:
 *
 * ```ts
 * export { mailConfig } from "#voltis/modules/Testing/Internal/Mail/MailFixtureDefaults";
 * ```
 *
 * A fixture that genuinely needs to vary mail config writes its own
 * `config/mail.ts` instead of importing this one.
 */
export const mailConfig: MailConfigShape = {
    default: "log",
    mailers: {
        log: { driver: "log" },
    },
};
