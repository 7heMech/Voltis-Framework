#!/usr/bin/env bun

import { CommandDispatcher } from "@voltis/modules/Console/CommandDispatcher";

const commandDispatcher = new CommandDispatcher();
const exitCode = await commandDispatcher.dispatch({
    currentWorkingDirectory: process.cwd(),
    argumentVector: process.argv.slice(2),
});

process.exit(exitCode);
