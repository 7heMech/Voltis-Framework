/**
 * One server-sent event, as StreamedBodyReader reads it: its event name
 * (`message` when the stream gives none) and its data, with the lines of
 * a multi-line event joined by newlines.
 */
export type ServerSentMessage = {
    readonly event: string;
    readonly data: string;
};
