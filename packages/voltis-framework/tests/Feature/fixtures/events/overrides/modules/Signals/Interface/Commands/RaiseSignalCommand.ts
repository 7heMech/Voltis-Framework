// Composed over `minimal-app` as `modules/Signals/Interface/Commands/RaiseSignalCommand.ts`.
import { Command, defineSignature, Input } from "@voltis/modules/Console/main";
import { log } from "@voltis/modules/Logging/main";
import { SignalRaisedEvent } from "../../Application/Events/SignalRaisedEvent";
import { SignalTrail } from "../../Application/Services/SignalTrail";

// Raises the named signal in the command's own scope, then logs the trail
// its listeners left.
export class RaiseSignalCommand extends Command
{
    public static readonly signature = defineSignature("signals:raise")
        .argument("name", { description: "The signal to raise" });

    public static readonly description = "Raise a signal from a command.";

    public constructor(private readonly trail: SignalTrail)
    {
        super();
    }

    public async handle(input: Input<typeof RaiseSignalCommand.signature>): Promise<number>
    {
        const signalName = input.argument("name");

        await this.dispatch(new SignalRaisedEvent(signalName));
        log().channel("Witness").info("The command read its trail.", { signal: signalName, trail: [...this.trail.entries()] });

        return Command.SUCCESS;
    }
}
