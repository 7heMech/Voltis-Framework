/**
 * One press of Ctrl+C, or one `kill`, as `Application.onTerminationSignal()`
 * hands it on: the signal, and whether a press came before it. Deliveries of
 * one press that arrive together count once, so `isRepeat` means a later,
 * deliberate press.
 */
export type TerminationSignalPress = {
    readonly signalName: "SIGTERM" | "SIGINT";
    readonly isRepeat: boolean;
};

/** What a long-running command does with each press. Must not throw. */
export type TerminationSignalListener = (press: TerminationSignalPress) => void;
