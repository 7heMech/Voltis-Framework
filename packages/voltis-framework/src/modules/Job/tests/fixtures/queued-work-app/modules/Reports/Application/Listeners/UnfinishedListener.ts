import { Listener } from "../../../../shared/Application/Listeners/Listener";

// A listener class that declares no handle(), so nothing could be
// delivered to it.
export class UnfinishedListener extends Listener
{
}
