import type { HandlerSteps } from "../../Services/FixtureBehaviour";
import { FixtureBehaviour } from "../../Services/FixtureBehaviour";
import { ProbeJobExceptionHandler } from "./ProbeJobExceptionHandler";

// The handler a suite maps on the job kernel, as an app's
// `bootstrap/JobKernel.ts` declares its `exceptionHandlers`.
export class MappedJobExceptionHandler extends ProbeJobExceptionHandler
{
    protected override steps(): HandlerSteps
    {
        return FixtureBehaviour.mappedHandler();
    }
}
