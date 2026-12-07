import type { Router } from 'voltis/http';
import { AppShellController } from '@shared/Interface/Controllers/AppShellController';
import { WelcomeController } from '@modules/Welcome/Interface/Controllers/WelcomeController';
import { welcomePages } from '@modules/Welcome/Interface/Routes/welcome.pages';

/**
 * The starter routes. A page's route answers with the shell the Vue
 * application starts in, and the page then reads what it shows from a
 * route under /data, through the browser's client.
 *
 * They sit outside the web group, so the starter runs with no database:
 * the web group starts a session, and sessions are stored in one. A route
 * that reads the session or the signed-in user goes in the web group, as
 * the Users module's /data and /action routes do.
 */
export function registerWelcomeRoutes(router: Router): void
{
    router.get(welcomePages.index, AppShellController.show).name('welcome');

    router.get('/data/welcome', WelcomeController.show).name('welcome.data');
}
