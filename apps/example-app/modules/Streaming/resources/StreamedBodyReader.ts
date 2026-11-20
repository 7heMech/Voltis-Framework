import type { ServerSentMessage } from './ServerSentMessage';

/**
 * Reads a response's body as it arrives, as pieces of text or as
 * server-sent events. Both are async generators, so a page reads them
 * with `for await`, and an aborted request ends the loop with the
 * request's `AbortError`.
 */
export class StreamedBodyReader
{
    /**
     * Each piece of the body, decoded as UTF-8, as it arrives. A piece is
     * whatever one read returns, so the server's writes can arrive split
     * or joined, depending on how the network carried them.
     */
    public static async *textPieces(response: Response): AsyncGenerator<string>
    {
        if (response.body === null)
        {
            throw new Error('The response has no body to read.');
        }

        const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();

        try
        {
            while (true)
            {
                const { done, value } = await reader.read();

                if (done)
                {
                    return;
                }

                yield value;
            }
        }
        finally
        {
            reader.releaseLock();
        }
    }

    /**
     * Each server-sent event in the body, once the blank line that ends
     * it has arrived, however the network split it. A block with no data,
     * such as a comment or the server's heartbeat, is not an event and is
     * skipped.
     */
    public static async *events(response: Response): AsyncGenerator<ServerSentMessage>
    {
        let unreadText = '';

        for await (const piece of StreamedBodyReader.textPieces(response))
        {
            unreadText = (unreadText + piece).replaceAll('\r\n', '\n');
            let blockEnd = unreadText.indexOf('\n\n');

            while (blockEnd !== -1)
            {
                const message = StreamedBodyReader.parseEventBlock(unreadText.slice(0, blockEnd));
                unreadText = unreadText.slice(blockEnd + 2);

                if (message !== null)
                {
                    yield message;
                }

                blockEnd = unreadText.indexOf('\n\n');
            }
        }
    }

    /**
     * One block of `field: value` lines. Only `event` and `data` are read:
     * the demo never resumes a stream it fetched, so `id` and `retry` are
     * not needed, and a line starting with a colon is a comment.
     */
    private static parseEventBlock(block: string): ServerSentMessage | null
    {
        let eventName = 'message';
        const dataLines: string[] = [];

        for (const line of block.split('\n'))
        {
            const colonIndex = line.indexOf(':');
            const fieldName = colonIndex === -1 ? line : line.slice(0, colonIndex);
            const fieldValue = colonIndex === -1 ? '' : line.slice(colonIndex + 1).replace(/^ /, '');

            if (fieldName === 'event')
            {
                eventName = fieldValue;
            }
            else if (fieldName === 'data')
            {
                dataLines.push(fieldValue);
            }
        }

        return dataLines.length === 0 ? null : { event: eventName, data: dataLines.join('\n') };
    }
}
