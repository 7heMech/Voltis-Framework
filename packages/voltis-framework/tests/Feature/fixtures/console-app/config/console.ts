/**
 * Console config for the command-dispatch feature tests. `banner: false`
 * keeps the `list` view free of the lazily-imported figlet banner so test
 * output stays plain text; `interactive: true` mirrors the userland default
 * (ConsoleIo still re-gates prompts on real TTYs, so tests never block).
 */
export const consoleConfig = {
    ansi: 'auto' as const,
    interactive: true,
    banner: false,
};
