/**
 * How a child command ended: the code it exited with, or, when a signal
 * stopped it before it could choose one, that signal's name.
 */
export type ChildCommandExit = {
    readonly exitCode: number | null;
    readonly signalCode: string | null;
};
