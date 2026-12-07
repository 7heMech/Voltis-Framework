import { AuthMailSendOutcome } from "@voltis/modules/Auth/Enums/AuthMailSendOutcome";

/**
 * What handing one auth email on came to. It is the `outcome` of the
 * outbox's `AuthMailHandOverReport`:
 *
 * - every `AuthMailSendOutcome`: the email was dealt with inside the
 *   call, and this is what the sender did with it;
 * - `Queued`: a queued job now holds the email, and a queue worker
 *   sends it;
 * - `SendFailed`: the email was to be sent inside the call, and could
 *   not be. The report's `error` says why. A link made for it was
 *   deleted, and a code made for it is kept as one that could not be
 *   sent, so the person can ask for another at once. The failure has
 *   been logged.
 */
export const AuthMailHandOverOutcome = {
    ...AuthMailSendOutcome,
    Queued: "queued",
    SendFailed: "send-failed",
} as const;

export type AuthMailHandOverOutcome = typeof AuthMailHandOverOutcome[keyof typeof AuthMailHandOverOutcome];
