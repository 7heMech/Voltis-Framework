import { Subscriber as FrameworkSubscriber } from 'voltis/application';

// The app-level base for subscribers: one class that handles several
// events, its static subscribe() declaring each event and the handler
// for it. Concrete subscribers extend this, never voltis/application's
// Subscriber directly, so app-wide subscriber conventions have one home;
// commit(), dispatch() and their siblings come with it.
export abstract class Subscriber extends FrameworkSubscriber
{
}
