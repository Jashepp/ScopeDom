
/**
 * Dev entry point - provides developer debugging tools
 */

import ScopeDom from "./scopedom.js";

import { devDebugger } from "./core/dev-debugger.js";

DEV: { ScopeDom.debugger = devDebugger; }

export default ScopeDom;
