/**
 * Thrown when `GlobalServiceSlot.bind` or `reset` is called while the
 * application is serving. Slots are process-wide, so changing one
 * mid-serve would swap or clear the service under every in-flight and
 * subsequent request. The write surface seals when `Application.run()`
 * has the server accepting requests and reopens when `shutdown()`
 * settles — slots bind once during module registration/boot, and tests
 * stub before `run()` or after shutdown, never mid-serve.
 */
export class SlotSealedError extends Error
{
    public static readonly displayName: string = "SlotSealedError";

    public readonly serviceLabel: string;
    public readonly attemptedAction: "bind" | "reset";

    public constructor(options: { readonly serviceLabel: string; readonly attemptedAction: "bind" | "reset" })
    {
        super(
            `GlobalServiceSlot.${options.attemptedAction} was called for ${options.serviceLabel} while the ` +
            "application is serving — changing a slot mid-serve would swap or clear the service under " +
            "every in-flight request. Bind once in the owning module's boot(); stub from tests before " +
            "run(), or after shutdown() settles."
        );
        this.name = "SlotSealedError";
        this.serviceLabel = options.serviceLabel;
        this.attemptedAction = options.attemptedAction;
    }
}
