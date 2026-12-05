// Composed over `minimal-app` as `modules/LateConfigure/Application/Services/TimerConfigureCall.ts`.
import { ConfigureAttempt } from "./ConfigureAttempt";
import type { ConfigureAttemptReport } from "./ConfigureAttempt";

/**
 * A call to `Auth.configure()` made by a timer the module arms in its
 * `boot()`, as an app that put the call off until later would make it.
 * The timer fires once the boot has gone on, and then waits for a
 * request to release it, so the call is made at a moment a suite knows
 * is after every module has booted, and in the timer's own async work:
 * outside every request's, command's and job's scope. The report is
 * handed back to the request that released it.
 */
export class TimerConfigureCall
{
    public static readonly displayName: string = "TimerConfigureCall";

    private static releaseCall: (() => void) | null = null;

    private static reportOfCall: Promise<ConfigureAttemptReport> | null = null;

    public static armAtBoot(): void
    {
        const released = new Promise<void>((resolveRelease) =>
        {
            TimerConfigureCall.releaseCall = resolveRelease;
        });

        TimerConfigureCall.reportOfCall = new Promise<ConfigureAttemptReport>((resolveReport) =>
        {
            const callConfigureOnceReleased = async function(): Promise<void>
            {
                await released;
                resolveReport(ConfigureAttempt.make());
            };

            setTimeout(callConfigureOnceReleased, 0);
        });
    }

    public static async releaseAndReport(): Promise<ConfigureAttemptReport>
    {
        if (TimerConfigureCall.releaseCall === null || TimerConfigureCall.reportOfCall === null)
        {
            throw new Error("The timer was never armed: LateConfigureModule.boot() arms it.");
        }

        TimerConfigureCall.releaseCall();

        return await TimerConfigureCall.reportOfCall;
    }
}
