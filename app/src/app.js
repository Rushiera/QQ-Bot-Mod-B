// app.js —— 应用装配
//
// 职责：把配置、日志、协议端宿主、协议端 WebUI 客户端、OneBot 客户端、HTTP 服务组装成一个应用。
// 边界：本文件只做装配与对外接口，具体能力在各子模块。

import path from 'node:path';
import { loadConfig, saveConfig, APP_DIR, DATA_DIR, PROJECT_DIR, CONFIG_PATH } from './config.js';
import { createLogger } from './log.js';
import { createShellLayout, readWebui, readOnebot } from './napcat/shell.js';
import { createNapcatHost } from './napcat/host.js';
import { createWebuiClient } from './napcat/webui.js';
import { createLogTail } from './napcat/logtail.js';
import { createOnebotClient } from './onebot/client.js';
import { createWebServer } from './web/server.js';
import { createGroupsApi } from './web/groups-api.js';
import { createBusinessProxy } from './web/business-proxy.js';
import { createCompanion } from './companion.js';
import { createBusinessClient, createBusinessHub } from './business.js';
import { createHotReload } from './hotreload.js';
import { createNavigator } from './navigator/index.js';
import { createLoginWatch } from './incident/login-watch.js';
import qrcode from 'qrcode-generator';

/**
 * 创建应用实例。
 *
 * @returns {Promise<object>} 应用接口
 */
export async function createApp() {
  // 业务面配置可被主进程的媒体能力**只读**复用（日语人称口径要读 personaByChat）——
  // 主进程本身不跑业务面（业务面在 worker 子进程），但 navigator 的动态 import 需要这个变量，
  // 否则 business/config.js 求值即抛、人称口径静默回落缺省（判例 2026-11-07）。
  if (!process.env.QQ_AGENT_DATA_DIR) {
    process.env.QQ_AGENT_DATA_DIR = path.join(PROJECT_DIR, '_unpack', 'data');
  }
  const config = loadConfig();
  const log = createLogger({ dir: path.join(DATA_DIR, 'logs'), level: 'info' });

  const layout = createShellLayout(config.napcat.shellDir, config.napcat.uin);
  const napcat = createNapcatHost({ layout, log });
  const logTail = createLogTail({ dir: layout.logsDir, log });
  // 协议端 WebUI 客户端——本应用访问协议端控制台的唯一出口（凭据 + QQ 登录面接口）
  const webuiApi = createWebuiClient({ layout, log });

  const onebotConfig = readOnebot(layout);
  const onebot = createOnebotClient({
    wsUrl: `ws://127.0.0.1:${onebotConfig.wsPort}`,
    token: onebotConfig.wsToken,
    log,
    reconnectMs: config.onebot.reconnectMs
  });

  // 登录异常探针——掉登录现场取证（只读；判据与产物见 incident/login-watch.js）
  const loginWatch = createLoginWatch({
    layout,
    webuiApi,
    businessLogDir: path.join(PROJECT_DIR, '_unpack', 'data', 'logs'),
    dataDir: DATA_DIR,
    log,
    ports: { ws: onebotConfig.wsPort, http: onebotConfig.httpPort },
    tuning: config.incident
  });

  const companion = createCompanion({
    exe: config.companion.exe,
    cwd: config.companion.cwd,
    log,
    enabled: config.companion.enabled
  });

  // 业务面配置接口客户端——群名单的读写面（只经它的 HTTP，不碰它的磁盘文件）
  const business = createBusinessClient({
    apiUrl: config.business.apiUrl,
    token: config.business.token,
    log
  });

  // 壳层能力注入点（截图等）——核心不依赖 Electron，由 main.js 按需挂上
  const hooks = { capture: null, shot: null, shell: null };

  // 领航员（design-qqbotb-navigator.md）——状态机 + CH4 猫面 + 观测 + 空闲守护 + 本地 API
  const navigator = createNavigator({ log, dataDir: DATA_DIR, config, onebot, hooks });

  // 业务面事件分发中心（单体 ⇄ 业务面的唯一通道）——唯一订阅点在本 hub；
  // 默认 mode='child'（子进程隔离），navigator 消费者走 kind='self'（只登记不投，防双投）。
  // R3-4：navigator 改由 hub 统一扇出——传 navigatorDeliver 即把它从「自订阅」切成
  // 「排队消费者」（kind='inline'），整条 WS 只剩一个订阅点。
  const businessHub = createBusinessHub({
    onebot,
    log,
    navigatorDeliver: navigator.viaHub ? (task) => navigator.handleEvent(task?.event ?? task) : null
  });
  // 分发中心快照回挂（观测面：GET /api/nav/hub）——不反向依赖，由装配处注入
  navigator.bindHubStatus(() => businessHub.status());

  // 开发期热重载（app/src/hotreload.js）——改业务面代码自动重启子进程。
  // 只自动面在业务面：单体侧改动只出声 + 标 appPending（重启 Electron 会断界面与领航观测）。
  const hotReload = createHotReload({
    rootDir: APP_DIR,
    projectDir: PROJECT_DIR,
    log,
    hub: businessHub,
    config: config.hotreload
  });

  const web = createWebServer({
    port: config.app.port,
    uiDir: path.join(APP_DIR, 'ui'),
    log,
    api: {
      ...navigator.api,
      'GET /api/status': async () => ({ body: await status() }),
      'GET /api/logs': async ({ query }) => ({ body: { logs: log.recent(Number(query.get('limit')) || 200) } }),
      'GET /api/config': async () => ({
        body: {
          config,
          paths: { app: APP_DIR, data: DATA_DIR, configFile: CONFIG_PATH, shellDir: layout.dir },
          configFile: layout.napcatFile
        }
      }),
      'POST /api/config': async ({ body }) => {
        const next = saveConfig(body ?? {});
        // 内存配置同步：closeToTray / autoStart 这类壳层读面要立即看到新值，
        // 只写磁盘会让它们读到启动时的旧快照（改了不生效，直到重启）。
        Object.keys(next).forEach((key) => { config[key] = next[key]; });
        // 壳层动作（开机自启注册表项）不在核心内——由 main.js 挂 hooks.shell 落地
        if (typeof hooks.shell === 'function') {
          try {
            hooks.shell(config.app || {});
          } catch (error) {
            log.warn('app', `壳层设置应用失败：${error?.message ?? error}`);
          }
        }
        return { body: { ok: true, config: next } };
      },
      // 群名单（业务面的 allow / deny）——读写都经业务面自己的 /api/config：
      // 它在内存里持有一份活配置，直改磁盘文件不生效。三条接口的实现见 web/groups-api.js。
      ...createGroupsApi({ business, log }),
      // 业务面通配代理：`/api/biz/*` → `127.0.0.1:3210/api/*`（前缀兜底在 web/server.js）
      ...createBusinessProxy({ business, log, token: config.business.token }),
      'POST /api/napcat/start': async () => ({ body: await napcat.start() }),
      'POST /api/napcat/stop': async () => ({ body: await napcat.stop() }),
      // QQ 登录面——只读状态；扫码入口走协议端自己的 WebUI（6099）。
      // 🔴 快速登录永久禁用：不提供「已存账号」列表，也不提供快速登录接口。
      'GET /api/qq/login': async () => {
        const state = await webuiApi.loginStatus();
        return { body: { ok: state.code === 0, status: state } };
      },
      // 二维码直出——用户只拿手机 QQ 扫，不需要登录协议端 WebUI
      'GET /api/qq/qrcode': async () => {
        const state = await webuiApi.loginStatus();
        if (state.code !== 0) return { body: { ok: false, error: state.message || '协议端未就绪' } };
        if (state.state?.isLogin) return { body: { ok: true, loggedIn: true } };
        const res = await webuiApi.call('/api/QQLogin/GetQQLoginQrcode');
        const url = String(res.data?.data?.qrcode ?? '');
        if (res.status !== 200 || !url) {
          return { body: { ok: false, error: res.data?.message || '二维码不可用' } };
        }
        const qr = qrcode(0, 'M');
        qr.addData(url);
        qr.make();
        return { body: { ok: true, loggedIn: false, url, image: qr.createDataURL(6, 4) } };
      },
      'POST /api/onebot/connect': async () => {
        onebot.connect();
        return { body: { ok: true } };
      },
      'POST /api/onebot/disconnect': async () => {
        onebot.close();
        return { body: { ok: true } };
      },
      // 开发期热重载（hotreload.js）——手动入口与状态读面；自动面由文件监视驱动。
      // 重载只换业务面子进程：界面与 OneBot 连接不动，重载期间事件进缓冲（不丢，只计溢出）。
      'POST /api/dev/reload': async ({ query }) => ({
        body: await hotReload.reloadNow({
          reason: query.get('reason') || 'api',
          auto: query.get('auto') === '1' || query.get('auto') === 'true'
        })
      }),
      'GET /api/dev/reload': async () => ({ body: hotReload.status() }),
      // 单体侧改动生效入口——Electron 自我重启（app.relaunch → app.exit）。
      // 非 Electron 环境（--run 直跑核心）明示不可用，不假装成功。
      'POST /api/dev/restart-app': async () => {
        if (typeof hooks.relaunch !== 'function') {
          return { body: { ok: false, error: '重启能力未注册（非 Electron 运行环境）' } };
        }
        log.info('app', '收到重启请求——应用将在 0.5 秒后自我重启（界面会短暂断开）');
        setTimeout(() => {
          try { hooks.relaunch(); } catch (reason) { log.error('app', `自我重启失败：${reason?.message ?? reason}`); }
        }, 500);
        return { body: { ok: true, restarting: true } };
      },
      'POST /api/incident/sample': async () => ({ body: { ok: true, sample: await loginWatch.tick() } }),
      'POST /api/debug/screenshot': async ({ query }) => {
        if (!hooks.capture) return { body: { ok: false, error: '截图能力未注册（非 Electron 运行环境）' } };
        const file = await hooks.capture(query.get('tab') || '');
        return { body: { ok: true, file } };
      }
    }
  });

  log.subscribe((entry) => web.broadcast('log', entry));

  /**
   * 汇总当前状态。
   *
   * @returns {Promise<object>} 状态
   */
  async function status() {
    const webui = readWebui(layout);
    const napcatState = await napcat.status();
    return {
      app: { port: web.address(), version: '0.1.0' },
      napcat: {
        ...napcatState,
        shellDir: layout.dir,
        uin: layout.uin,
        webuiUrl: `http://127.0.0.1:${webui.port}/webui/`
      },
      onebot: onebot.status(),
      business: businessHub.status?.() ?? null,
      companion: companion.state
    };
  }

  /**
   * 取协议端 WebUI 的登录凭据（界面自动登录用）。
   *
   * 凭据算法与接口形态归 WebUI 客户端（src/napcat/webui.js）——本函数只保留
   * 「启动期按轮次重试」这一档：协议端由本应用拉起时界面帧会先于 WebUI 就绪，
   * 就绪前 fetch 必然失败，故重试（每轮落日志，失败可见）；轮次用尽才回落空串。
   *
   * @param {number} [retries] 最大尝试次数
   * @param {number} [delayMs] 每轮间隔毫秒
   * @returns {Promise<string>} 凭据（失败返回空串）
   */
  async function webuiCredential(retries = 40, delayMs = 1000) {
    return webuiApi.login({ attempts: retries, delayMs });
  }

  /**
   * 启动应用。
   *
   * @returns {Promise<number>} 界面端口
   */
  async function start() {
    const port = await web.start();
    logTail.start();
    log.info('app', `QQBot mod B 启动（界面端口 ${port}）`);

    // 顺序是硬要求：协议端就绪后才拉业务面——业务面自己也会经 snowluma 通道拉协议端，
    // 协议端没起来就先拉它会出双实例（且那一路没有控制台隐藏）。
    const napcatReady = config.app.autostartNapcat
      ? napcat.start().catch((error) => {
        log.error('app', `协议端自启失败：${error?.message ?? error}`);
        return { ok: false };
      })
      : Promise.resolve({ ok: true, skipped: true });
    napcatReady
      .then(async () => {
        // WebUI 账户由本程序管理——不向人索取密码、不让人参与强制改密
        try {
          await webuiApi.ensureManagedPassword();
        } catch (error) {
          log.warn('webui', `WebUI 账户自管检查失败：${error?.message ?? error}`);
        }
      })
      .then(() => companion.ensure())
      .catch((error) => log.error('app', `业务面拉起失败：${error?.message ?? error}`));

    // 先订阅再接 WS：hub 是唯一订阅点，早于 onebot.connect() 才不漏首帧事件
    businessHub.start();

    if (config.onebot.autoConnect) {
      onebot.connect();
    }
    navigator.start();
    loginWatch.start();
    hotReload.start();
    return port;
  }

  /**
   * 停止应用。
   *
   * @returns {Promise<void>} 完成
   */
  async function stop() {
    // 先停文件监视：否则停机过程中自己的写盘会触发一次无谓重载
    hotReload.stop();
    // 再停分发（退订 + 通知子进程优雅退出），最后停其它消费者
    await businessHub.stop();
    navigator.stop();
    loginWatch.stop();
    onebot.close();
    logTail.stop();
    await web.stop();
    log.info('app', 'QQBot mod B 已停止');
  }

  return { start, stop, status, log, config, layout, hooks, navigator, businessHub, hotReload, loginWatch, webuiCredential, stopNapcat: () => napcat.stop() };
}
