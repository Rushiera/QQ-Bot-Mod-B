// napcat-host/index.mjs —— 协议端宿主 shim
//
// 作用：QQ Agent 的「SnowLuma 自动启动」通道只认 `<snowluma.dir>/node.exe + index.mjs`。
// 把 snowluma.dir 指到本目录，应用就会用**无窗口**方式拉起本脚本 → 本脚本再去拉起协议端。
//
// 2026-11-30 迁移：协议端从 NapCat 4.x 注入版（QQ 9.9.33-52230 + NapCatWinBootHook.dll 注入 QQ.exe）
// 换成 NapCat-M v4.18.45 Node 版：自带 QQ 9.9.31-49738 运行时，node.exe 直连 wrapper.node，
// 不启 QQ.exe、不注入进程、不改 qqnt.json。旧目录 runtime/NapCat/NapCat.52230.Shell 保留作回滚点，不再被拉起。
//
// 🔴 永不启用快速登录（-q 或任何账号参数）：登录只在 WebUI 由人完成，首次登录人工扫码/密码。
//
// 幂等：WebUI 端口已开 = 协议端已在运行 → 只驻留，不重复拉起（防双实例抢登录）。
// 驻留：本进程必须活着（应用据此判定「协议端运行中」）；协议端用 detached 起，独立存活。

import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';

const RUNTIME_DIR = 'D:\\Mau\\WorkSpace\\tools\\work\\napcat-m-runtime';
const WEBUI_PORT = 6099;

function portOpen(port, host = '127.0.0.1', timeoutMs = 800) {
  return new Promise((resolve) => {
    const sock = new net.Socket();
    const done = (v) => { try { sock.destroy(); } catch { /* ignore */ } resolve(v); };
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => done(true));
    sock.once('timeout', () => done(false));
    sock.once('error', () => done(false));
    sock.connect(port, host);
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (await portOpen(WEBUI_PORT)) {
  console.log(`[napcat-host] 协议端已在运行（WebUI ${WEBUI_PORT}）——本宿主仅驻留`);
} else {
  const nodeExe = path.join(RUNTIME_DIR, 'node.exe');
  const entry = path.join(RUNTIME_DIR, 'index.js');
  const child = spawn(nodeExe, [entry], {
    cwd: RUNTIME_DIR,
    windowsHide: true,
    detached: true,
    stdio: 'ignore',
    env: {
      ...process.env,
      // 🔴 永不做自动登录：显式清空，防止父进程环境变量被继承（源码 index.ts:199 / 200-235）
      NAPCAT_QUICK_ACCOUNT: '',
      NAPCAT_QUICK_PASSWORD: '',
      NAPCAT_QUICK_PASSWORD_MD5: '',
      // 🔴 显式禁用 bypass 组：napcat.json 里 bypass 字段一旦被删，schema 默认六项全 true（config.ts:11-18）
      NAPCAT_DISABLE_BYPASS: '1'
    }
  });
  child.unref();
  console.log(`[napcat-host] 已拉起协议端 NapCat-M（pid=${child.pid}，无窗口）`);
  let ready = false;
  for (let i = 0; i < 90; i++) {
    if (await portOpen(WEBUI_PORT)) { ready = true; break; }
    await sleep(1000);
  }
  console.log(`[napcat-host] 协议端 WebUI ${WEBUI_PORT} ${ready ? '就绪' : '超时未就绪'}`);
}

// 驻留：让应用认为「协议端进程活着」；协议端已 detached，不受本进程存亡影响。
setInterval(() => {}, 60000);
