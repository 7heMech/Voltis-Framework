import { Context, Controller, HttpResponse, bindController } from "@voltis/modules/Http/main";
import { HandlerHoldGate } from "../../Application/Services/HandlerHoldGate";
import { HoldProbeStore } from "../../Application/Services/HoldProbeStore";

/**
 * Drives the drain-budget-expiry scenario. `hold` is the request that never
 * finishes on its own AND deliberately ignores its abort signal — the shape
 * that forces the drain to spend its whole budget, fan out termination, and
 * then abandon the request rather than let it hold shutdown open forever.
 */
export class HoldControllerDefinition extends Controller
{
    public health(context: Context): HttpResponse
    {
        return context.response.json({ ok: true });
    }

    public async hold(context: Context): Promise<HttpResponse>
    {
        const probeKey = this.probeKey(context);
        HoldProbeStore.recordHandlerEntered(probeKey);

        // The abort is RECORDED but not acted on: the test asserts which abort
        // reason the drain fanned out, while the handler keeps holding so the
        // drain has to give up on it.
        context.request.signal.addEventListener("abort", () =>
        {
            HoldProbeStore.recordAbortReason(probeKey, this.describeReason(context.request.signal.reason));
        }, { once: true });

        await HandlerHoldGate.waitUntilReleased(probeKey);

        HoldProbeStore.recordHandlerCompleted(probeKey);

        return context.response.json({ completed: true, key: probeKey });
    }

    private probeKey(context: Context): string
    {
        const value = context.request.query.get("key");

        return typeof value === "string" && value.length > 0 ? value : "unkeyed";
    }

    private describeReason(reason: unknown): string
    {
        return reason instanceof Error ? reason.message : String(reason);
    }
}

export const HoldController = bindController(HoldControllerDefinition);
