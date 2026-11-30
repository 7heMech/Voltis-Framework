/** What an `HttpException` can be built with beside its status, code and message. */
export type HttpExceptionOptions = {
    readonly cause?: unknown;

    /**
     * What the client is told, when it should be less than the message.
     * The message is the server's own account, for its log and its
     * handlers. When left out, the client is told the message.
     */
    readonly clientMessage?: string;
};
