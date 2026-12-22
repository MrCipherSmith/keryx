#!/usr/bin/env -S bun --no-env-file --config=/dev/null
import { hubCommand, STANDALONE_HUB_HELP } from "./client-command";
if (import.meta.main)
    hubCommand(process.argv.slice(2), undefined, STANDALONE_HUB_HELP).catch((error: unknown) => {
        console.error(error instanceof Error ? error.message : "Hub command failed");
        process.exitCode = 1;
    });
