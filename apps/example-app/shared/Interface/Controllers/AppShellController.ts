import { Context, Controller, HttpResponse, HttpStatus, bindController } from 'voltis/http';
import { AppShellView } from '@shared/Interface/Views/AppShellView';

/**
 * Answers a page address with the shell the Vue application starts in.
 * A module's routes file names `show` for each page it has, and the
 * fallback route names `showNotFound` for every other page address.
 */
export class AppShellControllerDefinition extends Controller
{
    public static readonly displayName: string = 'AppShellController';

    /** A page the application has: the shell. */
    public async show(context: Context): Promise<HttpResponse>
    {
        return context.response.view(AppShellView, { hasSession: context.hasSession() });
    }

    /**
     * An address no route has: the same shell, with 404, so the Vue
     * router shows its not-found page and the status is still the true
     * one.
     */
    public async showNotFound(context: Context): Promise<HttpResponse>
    {
        return context.response.view(AppShellView, { hasSession: context.hasSession() }, HttpStatus.NOT_FOUND);
    }
}

export const AppShellController = bindController(AppShellControllerDefinition);
