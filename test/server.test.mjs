// lib/server.mjs 的启动/端口接管逻辑单测。
// 重点回归：端口被本插件的旧实例占着时**不能复用**——复用会把服务责任交给另一个进程，
// 那个进程一退出页面就「127.0.0.1 拒绝连接」（见 docs 踩坑 8）。
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { startServer, probeHealth } from "../lib/server.mjs";

const SERVICE = "magpie-usage-quota-board";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const close = (server) => new Promise((r) => server.close(r));

// 先占一个空闲端口再释放，避免和开发机上的 3499/3501 冲突
function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

test("正常启动：监听健康检查并拿到 token", async () => {
  const port = await freePort();
  const info = await startServer({ port, waitMs: 3000 });
  try {
    assert.equal(info.port, port);
    assert.match(String(info.token), /^[0-9a-f]{48}$/);
    assert.deepEqual(await probeHealth(port), { ok: true, service: SERVICE });
  } finally {
    await close(info.server);
  }
});

test("端口被本插件旧实例占着：不复用，等它退出后自己监听", async () => {
  const port = await freePort();
  const old = await startServer({ port, waitMs: 3000 });
  const pending = startServer({ port, waitMs: 6000 });
  // 让新实例进入「等待旧实例退出」分支，再放掉旧实例
  await sleep(500);
  await close(old.server);
  const fresh = await pending;
  try {
    // 旧实现这里返回 { reused: true, token: null }，服务实际属于旧进程 → 旧进程退出即消失
    assert.equal(fresh.reused, undefined);
    assert.equal(fresh.token !== null, true);
    assert.equal(fresh.server.listening, true);
    assert.deepEqual(await probeHealth(port), { ok: true, service: SERVICE });
  } finally {
    await close(fresh.server);
  }
});

test("端口被别的本地服务占用：立即报错，不空等", async () => {
  const port = await freePort();
  const other = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end("{}");
  });
  await new Promise((r) => other.listen(port, "127.0.0.1", r));
  const began = Date.now();
  try {
    await assert.rejects(() => startServer({ port, waitMs: 6000 }), /被另一个本地服务占用/);
    assert.ok(Date.now() - began < 3000, "别家服务占着端口时不该等到超时");
  } finally {
    await close(other);
  }
});

test("旧实例一直不退出：等到超时后给出可操作的错误", async () => {
  const port = await freePort();
  const old = await startServer({ port, waitMs: 3000 });
  try {
    await assert.rejects(() => startServer({ port, waitMs: 1200 }), /仍被本插件的另一个实例占用/);
  } finally {
    await close(old.server);
  }
});

test("宿主重复询问 server()：已在监听时立即返回，不再等端口", async () => {
  const { default: plugin, stopServer } = await import("../index.mjs");
  const port = await freePort();
  try {
    await plugin.server({}, { port });
    const began = Date.now();
    await plugin.server({}, { port });
    assert.ok(Date.now() - began < 500, "第二次调用不该再走一次端口等待");
    assert.deepEqual(await probeHealth(port), { ok: true, service: SERVICE });
  } finally {
    await stopServer();
  }
});

test("模块被重新 import（Magpie 热重载）后复用同一服务，端口不中断", async () => {
  const first = await import("../index.mjs");
  const port = await freePort();
  try {
    await first.default.server({}, { port });
    // 不同的 query 让 Node 返回一个新的模块实例，模拟 Magpie 重新 import 本插件
    const second = await import(new URL(`../index.mjs?reload=${Date.now()}`, import.meta.url).href);
    const began = Date.now();
    await second.default.server({}, { port });
    assert.ok(Date.now() - began < 500, "热重载后应复用本进程已有的服务，而不是再等端口");
    assert.deepEqual(await probeHealth(port), { ok: true, service: SERVICE });
  } finally {
    await first.stopServer();
  }
});

test("守护：服务被关掉后会在数秒内自动重建", async () => {
  const { default: plugin, stopServer } = await import("../index.mjs");
  const port = await freePort();
  try {
    await plugin.server({}, { port });
    const st = globalThis[Symbol.for("magpie-usage-quota-board.service")];
    // 模拟宿主重载插件：服务被关闭、引用被丢弃，但进程和已打开的页面都还在
    await new Promise((r) => st.server.close(r));
    st.server = null;
    let restored = false;
    for (let i = 0; i < 20; i++) {
      await sleep(500);
      const health = await probeHealth(port);
      if (health?.service === SERVICE) {
        restored = true;
        break;
      }
    }
    assert.ok(restored, "守护应在数秒内把服务重建起来（否则页面会一直 Failed to fetch）");
  } finally {
    await stopServer();
  }
});
