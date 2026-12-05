/**
 * The names of the gates the routes of the auth live fixture's
 * `SignInProbe` module wait at, which the sign-in live suites open
 * through `RequestGates`. Both sides read them from here, so a route
 * and the case that opens its gate never name it apart. Each names the
 * step a request is held at, so a case's race reads as the order it
 * runs in.
 */
export const SignInProbeGates = {
    /** A sign-in that has checked the password and attached the user, before its session is saved. */
    AfterSignIn: "sign-in-probe.after-sign-in",

    /** A sign-out whose session is loaded, before it signs the user out. */
    BeforeSignOut: "sign-in-probe.before-sign-out",

    /** A change of password that has written the user's row, before its session is saved. */
    AfterPasswordChange: "sign-in-probe.after-password-change",

    /** A confirmation of a new address whose session is loaded, before it takes the session's lock. */
    BeforeEmailChangeConfirmation: "sign-in-probe.before-email-change-confirmation",

    /** A confirmation of a new address that has written the user's row, before its session is saved. */
    AfterEmailChangeConfirmation: "sign-in-probe.after-email-change-confirmation",

    /** A request whose session the loader has read, before it answers. */
    RacingRequest: "sign-in-probe.racing-request",
} as const;

export type SignInProbeGates = typeof SignInProbeGates[keyof typeof SignInProbeGates];
