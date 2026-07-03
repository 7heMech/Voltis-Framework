#!/usr/bin/env bun

import { ConsoleBootstrap } from "@voltis/modules/Console/ConsoleBootstrap";

const consoleBootstrap = new ConsoleBootstrap();
const exitCode = await consoleBootstrap.run({
    currentWorkingDirectory: process.cwd(),
    argumentVector: process.argv.slice(2),
});

process.exit(exitCode);
