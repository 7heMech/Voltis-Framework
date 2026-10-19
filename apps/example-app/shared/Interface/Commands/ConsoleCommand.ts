import { Command } from 'voltis/console';

// The app-level extension point for every CLI command — the console
// sibling of the shared repository and application bases. Concrete
// commands extend this (never voltis/console's Command directly) so
// cross-cutting command helpers, shared defaults, and app-wide
// conventions have one home.
export abstract class ConsoleCommand extends Command
{
}
