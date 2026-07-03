import { env } from 'voltis/config';
import type { ConsoleConfigShape } from 'voltis/console';

export const consoleConfig: ConsoleConfigShape = {
    // ANSI colour in console output: 'auto' enables colour only on a TTY
    // (and honours NO_COLOR via the styling layer's own detection);
    // 'always' / 'never' force it. The --ansi / --no-ansi global flags
    // always win per invocation. CI images typically set CONSOLE_ANSI=never.
    ansi: env<'auto' | 'always' | 'never'>('CONSOLE_ANSI', 'auto'),

    // Master default for interactive prompts. false => behave as if
    // --no-interaction everywhere (cron, CI). Non-TTY streams and the -n
    // flag always force interactivity off regardless of this value.
    interactive: env<boolean>('CONSOLE_INTERACTIVE', true),

    // Whether the Voltis banner renders on bare `voltis` / `voltis list`.
    banner: env<boolean>('CONSOLE_BANNER', true),
};
