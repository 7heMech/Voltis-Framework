import type { HandlerSteps } from "../../Services/FixtureBehaviour";
import { FixtureBehaviour } from "../../Services/FixtureBehaviour";
import { ProbeJobExceptionHandler } from "./ProbeJobExceptionHandler";

// The handler `SelfHandledJob` declares as its own.
export class OwnJobExceptionHandler extends ProbeJobExceptionHandler
{
    protected override steps(): HandlerSteps
    {
        return FixtureBehaviour.ownHandler();
    }
}
