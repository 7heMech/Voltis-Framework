import type { ExceptionReport } from "@voltis/modules/ExceptionHandling/ExceptionReport";
import type { JobContext } from "@voltis/modules/Job/JobContext";
import { JobExceptionHandler } from "@voltis/modules/Job/ExceptionHandling/JobExceptionHandler";
import type { JobOutcome } from "@voltis/modules/Job/JobOutcome";
import type { HandlerSteps } from "../../Services/FixtureBehaviour";

// A job exception handler that behaves as the running case set in
// FixtureBehaviour: it can fail as it is built, in report() or in
// render(), or claim an outcome. A step the case left unset behaves as
// the base class does.
export abstract class ProbeJobExceptionHandler extends JobExceptionHandler
{
    public constructor()
    {
        super();
        this.steps().construct?.();
    }

    public override report(error: unknown, context: JobContext): ExceptionReport
    {
        const reportStep = this.steps().report;

        return reportStep === undefined ? super.report(error, context) : reportStep(error, context);
    }

    public override async render(error: unknown, context: JobContext): Promise<JobOutcome | null>
    {
        const renderStep = this.steps().render;

        return renderStep === undefined ? null : await renderStep(error, context);
    }

    protected abstract steps(): HandlerSteps;
}
