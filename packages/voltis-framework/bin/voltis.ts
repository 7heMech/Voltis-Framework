#!/usr/bin/env bun

import { ConsoleBootstrap } from "@voltis/modules/Console/ConsoleBootstrap";
import { ExitCode } from "@voltis/modules/Console/Types/ExitCode";

try
{
    const consoleBootstrap = new ConsoleBootstrap();
    const exitCode = await consoleBootstrap.run({
        currentWorkingDirectory: process.cwd(),
        argumentVector: process.argv.slice(2),
    });

    process.exit(exitCode);
}
catch (fatalError)
{
    // Last resort: the kernel guards its own dispatch pipeline, so
    // anything landing here failed before an io existed. Print the
    // raw error for diagnostics and exit deterministically instead of
    // dying on an unhandled rejection.
    // eslint-disable-next-line no-console -- the failure came before the console's output existed, so nothing else can report it
    console.error(fatalError);
    process.exit(ExitCode.Failure);
}
