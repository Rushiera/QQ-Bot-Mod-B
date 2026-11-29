// config.js —— 配置读写
//
// 职责：解析路径基准 → 加载默认配置 → 叠加 data/config.json 覆盖 → 暴露读写接口。
// 边界：协议端自身的参数（WebUI 端口与 token、OneBot 端口与 token）不在此重复声明——
//       运行时从 NapCat 自己的配置文件读取（单点真相源，避免两处配置漂移）。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const moduleDir = path.dirname(fileURLToPath(import.meta.url));

/** 应用根目录（app/）。 */
export const APP_DIR = path.resolve(moduleDir, '..');

/** 项目根目录（QQBotB/）。 */
export const PROJECT_DIR = path.resolve(APP_DIR, '..');

/** 数据根目录（app/data/）。 */
export const DATA_DIR = path.join(APP_DIR, 'data');

const CONFIG_FILE = path.join(DATA_DIR, 'config.json');

/** 默认配置——用户可用 data/config.json 覆盖单项，未提交字段保持默认。 */
const DEFAULTS = {
  app: {
    port: 3280,
    autostartNapcat: true,
    // 开机自启（随系统启动本应用）——Electron 侧 app.setLoginItemSettings 落地，重启后生效
    autoStart: false,
    // 点关闭时最小化到托盘（默认开：协议端与机器人要继续跑，关窗不等于退出）
    closeToTray: true
  },
  // 协议端 = NapCat-M v4.18.45 Node 版（自带 QQ 9.9.31-49738，node.exe 直连 wrapper.node，
  // 不启 QQ.exe、不注入、不改 qqnt.json）。旧注入目录只作回滚点，不再被拉起。
  napcat: {
    shellDir: path.join(PROJECT_DIR, '..', 'tools', 'work', 'napcat-m-runtime'),
    uin: '2405997337'
  },
  onebot: {
    autoConnect: true,
    reconnectMs: 3000
  },
  // 登录异常探针（incident/login-watch.js）——掉登录现场取证。
  // 2026-10-27 判例：掉登录后平台侧没有任何 kickoff 证据，「被踢 / 断网 / 协议端卡死」分不清；
  // 这套采样在掉线**之前**就开始留痕（每 intervalMs 一行，异常时落整份现场快照）。
  incident: {
    enabled: true,
    // 采样间隔——只读本地（WebUI 状态 + 端口 + 日志尾），不额外打 QQ 接口
    intervalMs: 30 * 1000,
    // 静默阈值：多久没有任何群消息就当作「疑似掉线」落现场（12:17:57 那次就是静默失联，无报错）
    silentMs: 30 * 60 * 1000
  },
  // 业务伴生进程（QQ Agent）——入口换成自研单体后，业务面由本应用按需拉起。
  // exe / cwd 都显式给出：绝不让它继承本应用的 cwd（判例 2026-10-10 工作目录钉死）。
  companion: {
    // 🔴 2026-11-30 Rushiera 定：关闭业务伴生进程（原版 `_unpack\QQ Agent.exe`）。
    // 业务面改用 app/src/business/ 那套 node 实现；要回退把 enabled 改回 true 即可。
    enabled: false,
    exe: path.join(PROJECT_DIR, '_unpack', 'QQ Agent.exe'),
    cwd: path.join(PROJECT_DIR, '_unpack')
  },
  // 业务面（QQ Agent）接口地址——群名单的读写面。
  // 写面只走它的 /api/config：业务面把配置加载在内存里活，直改磁盘文件它不重读
  // （写了不生效，下次启动才吃到），所以写必须经它的接口走「内存 + 磁盘」一体那条路。
  business: {
    apiUrl: 'http://127.0.0.1:3210',
    // 业务面若在设置里设了「控制台管理令牌」（它的 `server.token`），这里填同一个值；
    // 空 = 它未设令牌，读写免授权（默认态）。
    token: ''
  },
  // 开发期热重载（app/src/hotreload.js）——改业务面代码自动重启子进程，不再手动重开应用。
  // 只自动重载业务面：单体侧（main.js / src 下非 business 模块）改动不自动重启，
  // 重启 Electron 会断界面与领航观测，只出声 + 标 appPending，由人工按一下
  // （界面「重载」按钮 / POST /api/dev/restart-app）。
  hotreload: {
    enabled: true,
    // 防抖：一次保存常触发多个事件（编辑器临时文件 / 原子重命名）
    debounceMs: 800,
    // 空闲窗口：距最近一条群事件这么久才换进程——正在跑一轮对话时不动它（0 = 立刻）
    idleMs: 8000,
    // 业务面一直有事件时的强制上限，超过即强切并出声
    maxWaitMs: 180 * 1000,
    // 连续失败上限，达到即停自动重载（防「改坏了 → 无限崩溃重启」）
    failLimit: 2
  },
  // 领航员模式（design-qqbotb-navigator.md）——QQ 群指挥 CH4 猫群。
  // mainPort / vipUser / idleCloseMs 是行为参数；services 是开启回执的健康检查清单
  // （url 空 = 未接入，回执显示「未接入」）。
  navigator: {
    enabled: true,
    mainPort: 8080,
    vipUser: '569145850',
    idleCloseMs: 180 * 60 * 1000,
    // CH4 会话根（空 = 启动时从 CH4 受控根表自动解析：`<data>/sessions`）——
    // 有它才能读会话视图（末条发言者 / 收工态 / 本轮调用数）与 cat.cfg 的上工挂载。
    sessionsRoot: '',
    // 开场巡检最多截几只猫（0 = 不限——开启时把有会话的猫全部发一遍）
    tourLimit: 0,
    // 「截全」口径：开场巡检 / 手动截图取会话的条数上限（keyinfo max）——取够，不截尾
    tourKeyinfoMax: 80,
    // 「截全」口径：群内「截一下 X 的会话」取会话的条数上限（keyinfo max）——**0 = 全量**
    // （Rushiera 2026-10-16：majordomo 会话涨到 200+ 条，固定 80 条会把头截掉）
    shotKeyinfoMax: 0,
    // 长会话分段（Rushiera 2026-10-16）：会话卡内容高超过本值 → 按段截、按序发多张（1/N…N/N）；
    // 0 = 不分段（单张，撞 SHOT_MAX_HEIGHT 就截尾）。段高越小越清楚、张数越多。
    shotSegmentHeight: 12000,
    // 分段张数上限（安全阀）——超出只发最后 N 段，首张标注「更早 N 段未发」（不静默丢）
    shotSegmentMax: 12,
    // 前文整理重启：注入新会话的原文轨迹条数（0 = 不限）——「少量缩减」口径，保留近期原文
    resetTraceLimit: 100,
    // 抢救模式（design §六b）：代读目标猫完整前文（fullctx 全条目）的字符上限——超出保留头 30% + 尾 70%
    rescueMaxChars: 600000,
    // 代读猫（Rushiera 2026-10-30）：会话重建不再由目标猫自述，固定由 CH4 里专门做这事的猫代读；
    // 每次开工先给它开新会话（nav_new）清掉上一次抢救的内容——奖励"它自己不清，下次重建前才清"。
    // 空串 = 回落旧口径（挑空闲且最干净的猫）。
    rescueCat: 'nav_rescue',
    // 投递指令后自动做一次「猫会话分析」的延迟毫秒（0 = 关闭）——静默执行的反馈替代
    analyzeDelayMs: 60 * 1000,
    // 意图判断（N6 迁移第一刀：影子判断器）——群消息判 chat / instruct / generate。
    // llm:仅规则判不准时是否允许交 LLM 复核（影子期默认关，零外部调用）。
    intent: {
      llm: false,
      timeoutMs: 15000,
      maxTokens: 800
    },
    // 群消息接入（N6 第二刀）——mode:shadow 只落采集行（data/metrics/intent-<日期>.jsonl），零行为；
    // mode:live 由判断器直调领航员（开关 / 只读 / 生成 / 会话 / 投递），**切换前须先跑出影子基线**。
    // allow：live 下逐类放行（渐进切换，可回退）——缺省（空数组）= 全放行；
    //        给了清单就只放行清单内的动作类，取值 switch / readonly / shot / generate / session / send。
    //        建议顺序：readonly·shot → switch → generate → session → send。
    // viaHub：事件入口是否由业务面分发中心单点扇出（默认 true——两条 onEvent 订阅会跑两遍判断）。
    ingress: {
      mode: 'shadow',
      allow: [],
      viaHub: true
    },
    // 话术 / 教材自持（N6 清单 #4）——三级回落：业务面 roleText → role/*.md → 内置最小集。
    // roleDir 相对项目根；换源一律出声（log.warn），不静默降级。
    persona: {
      roleDir: 'role'
    },
    // think 摘要（会话分析「读全」的 think 段——交 LLM 总结，不整段倾倒原文）。
    // model 必须选快档：主模型对纯文本请求会先产数千 token 推理（2026-10-14 实测 65 秒、
    // 推理吃光 max_tokens 时 content 恒空）；enabled:false = 回落原文截断。
    summary: {
      enabled: true,
      model: 'deepseek-v4.1-flash',
      timeoutMs: 20000,
      // maxTokens 需留足推理空间：快档也是推理模型，整段播报素材的推理链可吃 350-900 token，
      // 400 会被推理吃光 → content 恒空（2026-10-14 实锤：播报精简回落分项）。1500 留足余量。
      maxTokens: 1500,
      maxChars: 4000
    },
    // 线表（A 方案 · 2026-11-09）——一次派活一条线，出站只认线内首报。
    // 判据依据：并发协议「换相粒度 = 线，不是轮」——线是人的注意力单位，轮是猫的行为单位。
    lines: {
      // 线外回复的处置：quiet = 静默（默认，降噪的全部价值）/ shot = 旧行为（每轮都截图发群）
      offLineOutbound: 'quiet',
      // 交报告后多久自动收线（毫秒）——A 期无验证猫，靠时间把「待收」清出活跃面
      closeAfterMs: 30 * 60 * 1000
    },
    services: [
      { key: 'ApiSiteAnalyzer', name: 'ApiSiteAnalyzer', kind: 'apisite', url: 'http://127.0.0.1:8766/api/sites' },
      { key: 'ComfyDock', name: 'ComfyDock', kind: 'comfydock', url: 'http://127.0.0.1:8971/api/summary' }
    ],
    // 图像编辑（design-qqbotb-navigator.md §十八）——把群里的图送上 ComfyDock 的
    // 「[生成]」工作区改图，出图自动回群。前置：领航员已开启 + ComfyDock 在线。
    comfy: {
      enabled: true,
      endpoint: 'http://127.0.0.1:8971',
      workspaceId: 'gen',
      pollMs: 5000,
      timeoutMs: 15 * 60 * 1000,
      // 请求者闸——先收成只有 VIP 本人能用（Rushiera 2026-10-11）；白名单以后做
      requireVip: true
    },
    // 群内生成能力（design-qqbotb-navigator.md §二十）——MOSS 生图 / IrodoriTTS 语音 /
    // WD Tagger 反推提示词。三者都走 ComfyDock 的本地生成器，产物由领航员直发回群。
    media: {
      enabled: true,
      endpoint: 'http://127.0.0.1:8971',
      // 请求者闸——先收成只有 VIP 本人能用（与图像编辑同口径）
      requireVip: true,
      // 提示词 / 台词自动翻译：中文 → 英文（MOSS）/ 日语（IrodoriTTS）。
      // 模型必须选快档：主模型对纯文本请求会先产数千 token 推理（见 navigator.summary 注释）。
      translate: {
        enabled: true,
        model: 'deepseek-v4.1-flash',
        timeoutMs: 30000,
        maxTokens: 3000,
        maxChars: 12000
      },
      moss: { pollMs: 2500, timeoutMs: 10 * 60 * 1000 },
      tts: { pollMs: 2500, timeoutMs: 10 * 60 * 1000 },
      tagger: { pollMs: 1500, timeoutMs: 3 * 60 * 1000 }
    }
  }
};

/**
 * 递归合并：以 defaults 为骨架，用 patch 覆盖同名叶子。
 *
 * @param {object} base 骨架对象
 * @param {object} patch 覆盖对象
 * @returns {object} 合并结果（新对象）
 */
function mergeDeep(base, patch) {
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
    return patch === undefined ? base : patch;
  }
  const out = { ...base };
  for (const key of Object.keys(patch)) {
    out[key] = mergeDeep(base?.[key], patch[key]);
  }
  return out;
}

/**
 * 读取磁盘配置（无文件时返回空对象）。
 *
 * @returns {object} 磁盘配置片段
 */
function readFileConfig() {
  try {
    if (!fs.existsSync(CONFIG_FILE)) return {};
    const text = fs.readFileSync(CONFIG_FILE, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(text);
  } catch (error) {
    // 配置损坏时不得静默回落默认值——把问题亮出来，由调用方决定是否继续
    throw new Error(`配置读取失败（${CONFIG_FILE}）：${error?.message ?? error}`);
  }
}

/**
 * 加载生效配置（默认值 + 磁盘覆盖）。
 *
 * @returns {object} 生效配置
 */
export function loadConfig() {
  return mergeDeep(DEFAULTS, readFileConfig());
}

/**
 * 写入配置片段（与现有磁盘内容合并后落盘）。
 *
 * @param {object} patch 待写入片段
 * @returns {object} 落盘后的完整配置
 */
export function saveConfig(patch) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const next = mergeDeep(loadConfig(), patch);
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

/** 配置文件的绝对路径（供界面展示）。 */
export const CONFIG_PATH = CONFIG_FILE;
