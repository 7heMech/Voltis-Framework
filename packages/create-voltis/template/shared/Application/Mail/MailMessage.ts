import { MailMessage as FrameworkMailMessage } from 'voltis/mail';

// The app-level base for mail classes: one kind of email the app sends,
// with its data in this.props and its subject and bodies as methods.
// Concrete mail classes extend this, never voltis/mail's MailMessage
// directly, so app-wide mail conventions, such as a sender every mail
// shares, have one home.
export abstract class MailMessage<PropsType extends object = Record<string, never>> extends FrameworkMailMessage<PropsType>
{
}
