import { getGlobalMailManager } from "#voltis/modules/Mail/Internal/GlobalMailManagerAccessor";
import type { MailManager } from "#voltis/modules/Mail/MailManager";

/**
 * Returns the currently bound `MailManager`. The function twin of the
 * `Mail` facade, for where a function reads better in an expression:
 *
 *   ```ts
 *   await mail().to(user.email).send(WelcomeMail, { name: user.name });
 *   ```
 */
export function mail(): MailManager
{
    return getGlobalMailManager();
}
