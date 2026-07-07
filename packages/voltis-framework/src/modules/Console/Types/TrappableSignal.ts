/**
 * The OS signals a command may trap via `this.trap(...)`. The set is
 * deliberately explicit — signals like SIGKILL cannot be trapped, and
 * SIGINT/SIGTERM are the pair long-running commands (queue workers,
 * watchers) genuinely need for graceful shutdown.
 */
export type TrappableSignal = "SIGINT" | "SIGTERM" | "SIGHUP" | "SIGQUIT" | "SIGUSR1" | "SIGUSR2";
