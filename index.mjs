// magpie-usage-quota-board 的宿主部分：magpie 的 Bun 宿主加载它并询问页面服务。
// 服务跑在宿主进程里，magpie 停止插件时它随之停止。架构参照 @magpie-community/page-usage-tree。
import { startServer } from "./lib/server.mjs";

// 为什么挂在 globalThis 上而不是模块变量：
// Magpie 在插件文件/配置变化（含 `magpie plugin add .`）时会重新 import 本模块（热重载）。
// 模块变量随旧模块一起被丢弃，旧模块里的 http server 一旦失去全部强引用，端口就会被回收
// → 已打开的页面轮询开始「Failed to fetch」，且必须重开插件页才会再调用 server()。
// 把服务句柄放在 globalThis，它就能活得比模块久；新模块加载时认得出「这是本进程自己的服务」
// （同一进程、同一端口、同一 token），直接复用，端口不断。
// 注意：这不是旧实现那种「复用别人的进程」——跨进程的端口占用仍由 startServer 等待接管。
const KEY = Symbol.for("magpie-usage-quota-board.service");

function state() {
  if (!globalThis[KEY]) globalThis[KEY] = { server: null, port: null, starting: null };
  return globalThis[KEY];
}

export default {
  id: "magpie-usage-quota-board",
  server: async (_input, options) => {
    const port = Number(options?.port) || 3499;
    const st = state();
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

// 关掉本进程起的服务（本地自验与单测用）。magpie 停止插件时是整个进程结束，
// 端口随之释放，不需要它。
export function stopServer() {
  const st = state();
  const server = st.server;
  st.server = null;
  st.starting = null;
  if (!server) return Promise.resolve();
  return new Promise((resolve) => server.close(() => resolve()));
}
