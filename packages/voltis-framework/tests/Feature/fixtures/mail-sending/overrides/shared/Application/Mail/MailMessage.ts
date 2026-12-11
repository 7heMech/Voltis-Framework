// Composed over `minimal-app` as `shared/Application/Mail/MailMessage.ts`.
import { MailMessage as FrameworkMailMessage } from "#voltis/modules/Mail/main";

/**
 * The app-level base for mail classes, as a new app's shared tree
 * declares it.
 */
export abstract class MailMessage<PropsType extends object = Record<string, never>> extends FrameworkMailMessage<PropsType>
{
}
