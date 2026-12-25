#!/usr/bin/env node
import { runAction } from "./runAction.js";

process.exitCode = await runAction(process.env, (text) => process.stdout.write(text));
