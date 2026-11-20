import { Module } from 'voltis/system';
import type { ServiceContainer } from 'voltis/container';
import { Router } from 'voltis/http';
import { registerStreamingRoutes } from '@modules/Streaming/Interface/Routes/streaming.routes';

/**
 * Showcase module for the response-streaming surface — `response.stream()`
 * chunked bodies, relayed upstream streams, server-sent events with
 * `Last-Event-ID` resume, and the `request.signal` client-disconnect signal
 * driving a simulated LLM token stream.
 *
 * Deliberately Interface-only: it has no domain of its own and exists purely
 * to demonstrate the streaming trio end to end. Open `/streaming` in a
 * browser for the demo page, a view (`Interface/Views/StreamingDemoView.ts`)
 * whose script (`resources/streaming-demo.ts`) calls every route, or
 * `curl -N` any of the routes. See `Interface/Controllers/StreamController.ts`
 * for the worked examples.
 */
export class StreamingModule extends Module
{
    public static readonly displayName: string = 'StreamingModule';

    public register(_container: ServiceContainer): void
    {
        // Nothing to bind: the controller has no injected services — every
        // route works directly off the Context.
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        const router = await container.resolve(Router);
        registerStreamingRoutes(router);
    }
}
