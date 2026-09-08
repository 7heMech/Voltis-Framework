/**
 * The JavaScript timer's delay ceiling: a `setTimeout` delay past
 * 2^31 − 1 milliseconds fires at once. Every window the module turns
 * into a timer — the stream idle watchdog's, in config and per call —
 * is bounded here, by the one number for the one reason.
 */
export class TimerDelayCeiling
{
    public static readonly MAXIMUM_DELAY_MS: number = 2_147_483_647;
}
