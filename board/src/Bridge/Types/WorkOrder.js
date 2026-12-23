// The Plan tab's Up next and Later (story #399) are the shared views/work-order.mjs: the bridge serves the order (GET
// /v1/stories `work`, bridge/queue.mjs workOrderServed), the board makes the words here at draw time, in the device's
// time zone. The path is the one spago's output has (output/<Module>/foreign.js).
import {workOrderView} from "../../../views/work-order.mjs";

export const workOrderOf = j => now => workOrderView(j, now > 0 ? now : Date.now());
