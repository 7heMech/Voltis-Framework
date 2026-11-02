import type { Router } from 'voltis/http';
import { WelcomeController } from '@modules/Welcome/Interface/Controllers/WelcomeController';

/** The starter route: GET / answers with a welcome. */
export function registerWelcomeRoutes(router: Router): void
{
    router.get('/', WelcomeController.index).name('welcome');
}
