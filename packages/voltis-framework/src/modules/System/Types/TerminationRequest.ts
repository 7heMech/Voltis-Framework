import type { TerminationCause } from "#voltis/modules/System/Enums/TerminationCause";

/**
 * A request that a long-running command stop, as
 * `Application.onTerminationRequest()` hands it on.
 *
 * A signal is one press of Ctrl+C, or one `kill`. Deliveries of one press
 * that arrive together count once, so `isRepeat` means a later, deliberate
 * press.
 *
 * A fatal failure is handed on once: the process can no longer be trusted,
 * so the command stops what it is doing and returns, and the process then
 * shuts down and exits with code 1. A second fatal failure exits the
 * process at once and is never handed on.
 */
export type TerminationRequest =
    | {
        readonly cause: typeof TerminationCause.Signal;
        readonly signalName: "SIGTERM" | "SIGINT";
        readonly isRepeat: boolean;
    }
    | { readonly cause: typeof TerminationCause.FatalFailure };

/** What a long-running command does with each request. Must not throw. */
export type TerminationRequestListener = (request: TerminationRequest) => void;
