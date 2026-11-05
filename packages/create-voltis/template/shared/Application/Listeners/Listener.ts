import { Listener as FrameworkListener } from 'voltis/application';

// The app-level base for listeners: the class that reacts to one kind of
// event, declaring its own handle(). Concrete listeners extend this,
// never voltis/application's Listener directly, so app-wide listener
// conventions have one home; commit(), dispatch() and their siblings
// come with it.
export abstract class Listener extends FrameworkListener
{
}
