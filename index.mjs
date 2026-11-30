// magpie-usage-quota-board 的宿主部分：magpie 的 Bun 宿主加载它并询问页面服务。
// 服务跑在宿主进程里，magpie 停止插件时它随之停止。架构参照 @magpie-community/page-usage-tree。
import { startServer, probeHealth } from "./lib/server.mjs";

// 状态挂在 globalThis 上而不是模块变量里：
// Magpie 在插件文件/配置变化时会重新 import 本模块（热重载）。模块变量随旧模块一起被丢弃，
// 旧模块里的 http server 一旦失去全部强引用就会被回收、端口关闭 → 已打开的页面开始
// 「Failed to fetch」，而且没有任何东西会再调用 server()。见 docs 踩坑 9。
const KEY = Symbol.for("magpie-usage-quota-board.service");
const SERVICE = "magpie-usage-quota-board";

// 守护：宿主重载模块时会把服务一起关掉，但进程还活着、页面还开着。
// 每 5 秒检查一次，服务没了就按上次的端口重建，最多等 3 秒旧实例退出。
const GUARD_MS = 5000;
const RESTORE_WAIT_MS = 3000;

function state() {
  if (!globalThis[KEY]) {
    globalThis[KEY] = { server: null, port: null, starting: null, guard: null, restoring: false };
  }
  return globalThis[KEY];
}

function ensureGuard() {
  const st = state();
  if (st.guard) return;
  st.guard = setInterval(() => {
    const s = state();
    if (!s.port || s.server?.listening || s.starting || s.restoring) return;
    s.restoring = true;
    // 端口上已经有服务就别重建：可能是 Magpie 重启后还没退出的旧宿主（新旧共存属正常过渡），
    // 也可能是别的程序占着端口。此时强行 startServer 只会打一堆失败日志，服务本身没坏。
    probeHealth(s.port)
      .then((health) => {
        if (health) return null;
        return startServer({ port: s.port, waitMs: RESTORE_WAIT_MS }).then((info) => {
          s.server = info.server;
          s.port = info.port;
          console.log(`[${SERVICE}] service restored on http://127.0.0.1:${info.port}`);
        });
      })
      .catch((error) => console.log(`[${SERVICE}] restore failed: ${error?.message || error}`))
      .finally(() => {
        s.restoring = false;
      });
  }, GUARD_MS);
  // 不让守护定时器拦住宿主退出
  st.guard.unref?.();
}

// 模块一被加载就守起来：即使 Magpie 重载后不再调用 server()，守护也会把服务拉回来
ensureGuard();

export default {
  id: "magpie-usage-quota-board",
  server: async (_input, options) => {
    const port = Number(options?.port) || 3499;
    const st = state();
    st.port = port; // 让守护记住端口
    ensureGuard();
    // 本进程已在监听：magpie 重复询问或热重载后直接返回
    if (st.server?.listening) return {};
    if (!st.starting) {
      st.starting = startServer({ port }).then(
        (info) => {
          st.server = info.server;
          st.port = info.port;
          st.starting = null;
          return info;
        },
        (error) => {
          st.starting = null;
          throw error;
        },
      );
    }
    await st.starting;
    return {};
  },
};

// 关掉本进程起的服务与守护（本地自验与单测用）。magpie 停止插件时是整个进程结束，
// 端口随之释放，不需要它。
export function stopServer() {
  const st = state();
  if (st.guard) {
    clearInterval(st.guard);
    st.guard = null;
  }
  const server = st.server;
  st.server = null;
  st.starting = null;
  if (!server) return Promise.resolve();
  return new Promise((resolve) => server.close(() => resolve()));
}
