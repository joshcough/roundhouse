import {atEndLongEnough, onScreen as on} from "../Utils.Unread/foreign.js";
export const onScreen = o => on(o.items, o.st, o.from, o.h);
export const atEnd = o => atEndLongEnough(o.gap, o.since < 0 ? null : o.since, o.now);
