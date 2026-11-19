/** A watch on an application's source that is running, and can be closed. */
export type SourceWatch = {

    /** Stops watching. Closing a watch that is already closed does nothing. */
    readonly close: () => void;
};
