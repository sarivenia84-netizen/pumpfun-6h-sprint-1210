// Grader entrypoint for the pump.fun replay momentum scalper.
// Imports the vendored SDK shim and the strategy module, then runs the bot
// with the default parameters configured for the development window.

import { runBot } from './vendor/agentfun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));