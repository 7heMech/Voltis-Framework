// Composed over `minimal-app` as `modules/Errands/Interface/Controllers/Exceptions/ErrandsControllerExceptionHandler.ts`.
import { ControllerExceptionHandler, HttpStatus } from "#voltis/modules/Http/main";
import type { Context, HttpResponse } from "#voltis/modules/Http/main";
import { ErrandRefusedException } from "../../../Application/Exceptions/ErrandRefusedException";

// Answers a refused errand with a 409. Under the sync driver a job runs
// inside the request that queued it, so a job that fails comes back here.
export class ErrandsControllerExceptionHandler extends ControllerExceptionHandler
{
    public static readonly displayName: string = "ErrandsControllerExceptionHandler";

    public override async render(error: unknown, context: Context): Promise<HttpResponse | null>
    {
        if (error instanceof ErrandRefusedException)
        {
            return context.response.json({ error: "errand_refused", key: error.key, message: error.message }, HttpStatus.CONFLICT);
        }

        return null;
    }
}
