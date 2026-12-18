/** 弹窗、素材库、后台必须使用同一套地址规则和采集器。开发者版的入口在商店包中被物理裁掉。 */
import * as single from "./single-collect.js";

let engine = single;
/* @dev-only */
import * as full from "./collect-core.js";
engine = full;
/* @end-dev-only */

export const { collectableInfo, collectUrl } = engine;
