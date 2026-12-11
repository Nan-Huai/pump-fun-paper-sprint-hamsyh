// Pump.fun 6h Paper Sprint entry (u-hamsyh): launch sniper + guardrail filler.
//
// The grader runs `node /bot/main.ts` on Node 22. The strategy lives in
// strategy.ts; the wire shim is the kit's sdk/ts/makefun-bot.ts, vendored
// byte for byte under vendor/ (it is the kit's own SDK, not authored code).

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
