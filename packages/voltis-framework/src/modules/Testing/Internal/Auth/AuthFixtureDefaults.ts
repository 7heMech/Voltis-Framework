import type { AuthConfigShape } from "#voltis/modules/Auth/Config/AuthConfig";

/**
 * Canonical `auth.*` config payload for framework test fixtures.
 *
 * `AuthFrameworkModule.register()` requires `auth.pages` to be present
 * in the global config tree, so any fixture that drives
 * `Application.boot()` end-to-end must ship a `config/auth.ts` file.
 * Most fixtures sign nobody in; they just need the key present so the
 * boot check passes. Every other setting is left out, so each takes the
 * default `AuthSettings` applies.
 *
 * Re-export this from each fixture's `config/auth.ts`:
 *
 * ```ts
 * export { authConfig } from "#voltis/modules/Testing/Internal/Auth/AuthFixtureDefaults";
 * ```
 *
 * A fixture that genuinely needs to vary auth config writes its own
 * `config/auth.ts` instead of importing this one.
 */
export const authConfig: AuthConfigShape = {
    pages: {
        signIn: "/sign-in",
        home: "/",
        verifyEmail: "/verify-email",
        resetPassword: "/reset-password",
        setPassword: "/set-password",
        magicLink: "/sign-in/link",
    },
};
