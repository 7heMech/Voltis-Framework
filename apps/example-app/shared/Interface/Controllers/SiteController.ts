import { Context, Controller, HttpResponse, bindController } from 'voltis/http';
import { HomeView } from '@shared/Interface/Views/HomeView';

/** The pages no one module owns. */
export class SiteControllerDefinition extends Controller
{
    public static readonly displayName: string = 'SiteController';

    /** The front page, rendered on the server. */
    public async home(context: Context): Promise<HttpResponse>
    {
        return context.response.view(HomeView);
    }
}

export const SiteController = bindController(SiteControllerDefinition);
