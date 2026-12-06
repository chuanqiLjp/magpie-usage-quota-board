// 口径层单测：quota.mjs（窗口挑选、qwenwork 文字解析、供应商聚合）
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseQwenWorkBalance,
  pickAccountWindow,
  progressColor,
  buildQuotaBoard,
  accountAliases,
} from "../lib/quota.mjs";

test("parseQwenWorkBalance 解析真实样例", () => {
  const r = parseQwenWorkBalance("399.99 credits (monthly 99.99 · long-term 300)");
  assert.deepEqual(r, { remaining: 399.99, limit: 399.99, monthly: 99.99, longTerm: 300 });
  const r2 = parseQwenWorkBalance("400 credits (monthly 100 · long-term 300)");
  assert.deepEqual(r2, { remaining: 400, limit: 400, monthly: 100, longTerm: 300 });
});

test("parseQwenWorkBalance 非法输入返回 null", () => {
  assert.equal(parseQwenWorkBalance(""), null);
  assert.equal(parseQwenWorkBalance("no numbers here"), null);
  assert.equal(parseQwenWorkBalance("monthly 100 only"), null);
  assert.equal(parseQwenWorkBalance(undefined), null);
});

test("pickAccountWindow：trae-cn 取 Credits 窗口", () => {
  const account = {
    provider: "trae-cn",
    windows: [{ name: "Credits", used: 12.8, amount: 460.79, limit: 3600, unit: "credits" }],
  };
  const w = pickAccountWindow(account);
  assert.equal(w.used, 460.79);
  assert.equal(w.limit, 3600);
});

test("pickAccountWindow：raccoon 忽略 Daily pool", () => {
  const account = {
    provider: "raccoon",
    windows: [
      { name: "Daily pool", amount: 1336, limit: 2100, unit: "credits" },
      { name: "Credits", amount: 436, limit: 7200, unit: "credits" },
    ],
  };
  const w = pickAccountWindow(account);
  assert.equal(w.used, 436);
  assert.equal(w.limit, 7200);
});

test("pickAccountWindow：codearts 取「总积分」窗口", () => {
  const account = {
    provider: "codearts",
    windows: [
      { name: "总积分", amount: 396.35, limit: 4600, unit: "credits" },
      { name: "基础积分包", amount: 0, limit: 500, unit: "credits" },
      { name: "赠送积分包", amount: 396.35, limit: 4100, unit: "credits" },
    ],
  };
  const w = pickAccountWindow(account);
  assert.equal(w.used, 396.35);
  assert.equal(w.limit, 4600);
});

test("pickAccountWindow：qoder-team 取 Total credits，不与 Add-on 叠加", () => {
  const account = {
    provider: "qoder-team",
    windows: [
      { name: "Total credits", used: 25, remaining: 75, limit: 1200, unit: "credits" },
      { name: "Credits", used: 25, remaining: 75, limit: 800, unit: "credits" },
      { name: "Add-on credits", used: 0, remaining: 100, limit: 400, unit: "credits" },
    ],
  };
  const w = pickAccountWindow(account);
  // Total 已含 Credits + Add-on，不能再相加；used 是百分比且无 amount → 绝对已用 = 1200 × 25%
  assert.equal(w.limit, 1200);
  assert.equal(w.used, 300);
});

test("pickAccountWindow：qoder-team 缺 Total credits 时回退 Credits", () => {
  const account = {
    provider: "qoder-team",
    windows: [{ name: "Credits", used: 12.5, remaining: 87.5, limit: 800, unit: "credits" }],
  };
  const w = pickAccountWindow(account);
  assert.equal(w.limit, 800);
  assert.equal(w.used, 100);
});

test("pickAccountWindow：qoder-team 窗口缺 limit 返回 null，保留网关原文", () => {
  const account = {
    provider: "qoder-team",
    windows: [{ name: "Credits", used: 100, remaining: 0, display: "no credits left" }],
  };
  assert.equal(pickAccountWindow(account), null);
  const board = buildQuotaBoard({ data: [account] });
  const row = board.providers[0].accounts[0];
  // 「不知道」不写成 0：总量/已用保持 null
  assert.equal(row.limit, null);
  assert.equal(row.used, null);
  assert.equal(row.note, "no credits left");
  // 不计入供应商汇总
  assert.equal(board.providers[0].limit, 0);
  assert.equal(board.providers[0].unresolvable, 1);
});

test("pickAccountWindow：qwenwork 从 balance 文字解析", () => {
  const account = { provider: "qwenwork", windows: [], balance: "400 credits (monthly 100 · long-term 300)" };
  const w = pickAccountWindow(account);
  assert.equal(w.used, 0);
  assert.equal(w.limit, 400);
});

test("pickAccountWindow：dumate 取 Points 窗口，已用按 limit × used% 折算", () => {
  // Points 窗口没有 amount，used 是百分比；remaining 是占位值，不能当未使用
  const account = {
    provider: "dumate",
    windows: [{ name: "Points", used: 12.5, remaining: 100, display: "187.50 / 1500.00", limit: 1500, unit: "points" }],
  };
  const w = pickAccountWindow(account);
  assert.equal(w.limit, 1500);
  assert.equal(w.used, 187.5);
  assert.equal(w.unit, "points");
  // buildQuotaBoard：未使用 = 总量 - 已使用，不取窗口的 remaining
  const board = buildQuotaBoard({ data: [{ ...account, alias: "账号A", user: "user-1" }] });
  const row = board.providers[0].accounts[0];
  assert.equal(row.remaining, 1312.5);
  assert.equal(board.providers[0].limit, 1500);
});

test("pickAccountWindow：autoclaw-cn 以「积分余额」为主口径", () => {
  // 主口径：积分余额（总量 = balance + spent，已用 = spent）。
  // 这里故意让「本轮消耗」给出不同的数字，用来证明优先取的是积分余额。
  const account = {
    provider: "autoclaw-cn",
    windows: [
      { name: "每日签到", used: 0, remaining: 100, display: "今日已签 ✓ +200" },
      { name: "积分余额", used: 0, remaining: 100, unit: "积分", balance: 900, spent: 100 },
      { name: "本轮消耗", used: 10, remaining: 90, amount: 500, limit: 5000, display: "500 / 5,000 积分 · 今日 -500 · 今日 +500" },
      { name: "活动积分", used: 0, remaining: 100, display: "剩 1,500（2 个活动） · 已领 2,000 · 过期 0（近期）" },
    ],
  };
  const w = pickAccountWindow(account);
  assert.equal(w.limit, 1000);
  assert.equal(w.used, 100);
  assert.equal(w.unit, "积分");
});

test("autoclaw-cn：积分余额 / 活动积分 / 每日签到以原文拼进账号行 note", () => {
  const board = buildQuotaBoard({
    data: [
      {
        provider: "autoclaw-cn",
        name: "AutoClaw 国内 (Zhipu)",
        alias: "账号A",
        user: "user-1",
        windows: [
          { name: "每日签到", used: 0, remaining: 100, display: "今日已签 ✓ +200" },
          { name: "积分余额", used: 0, remaining: 100, unit: "积分", balance: 900, spent: 100 },
          { name: "本轮消耗", used: 10, remaining: 90, amount: 100, limit: 1000, display: "100 / 1,000 积分 · 今日 -100 · 今日 +500" },
          { name: "活动积分", used: 0, remaining: 100, display: "剩 1,500（2 个活动） · 已领 2,000 · 过期 0（近期）" },
        ],
      },
    ],
  });
  const row = board.providers[0].accounts[0];
  // 数值列正常
  assert.equal(row.limit, 1000);
  assert.equal(row.used, 100);
  // 附加信息：积分余额取「balance + unit」（它没有 display），其余取 display；顺序与网关一致
  assert.equal(row.note, "积分余额：900 积分 · 每日签到：今日已签 ✓ +200 · 活动积分：剩 1,500（2 个活动） · 已领 2,000 · 过期 0（近期）");
});

test("autoclaw-cn：当天没用过（网关不给「本轮消耗」）时，积分余额照常出数", () => {
  // 主口径是「积分余额」，所以缺「本轮消耗」不影响出数——这正是本 bug 的修复点
  const board = buildQuotaBoard({
    data: [
      {
        provider: "autoclaw-cn",
        alias: "账号A",
        user: "user-1",
        balance: "9,978 积分",
        windows: [
          { name: "每日签到", used: 0, remaining: 100, display: "今日已签 ✓ +200" },
          // 该窗口的 used / remaining 是占位值（恒 0 / 100），只能用 balance / spent
          { name: "积分余额", used: 0, remaining: 100, unit: "积分", balance: 4321, spent: 0 },
        ],
      },
    ],
  });
  const p = board.providers[0];
  const row = p.accounts[0];
  assert.equal(row.limit, 4321);
  assert.equal(row.used, 0);
  assert.equal(row.remaining, 4321);
  assert.equal(row.pct, 0);
  assert.equal(p.count, 1);
  assert.equal(p.unresolvable, 0);
  // 回退成功时不再追加「· 余额 …」，note 只有三项附加信息
  assert.equal(row.note, "积分余额：4321 积分 · 每日签到：今日已签 ✓ +200");
});

test("autoclaw-cn：积分余额的 used / remaining 占位值不得当成已用与未使用", () => {
  const account = {
    provider: "autoclaw-cn",
    windows: [{ name: "积分余额", used: 0, remaining: 100, unit: "积分", balance: 900, spent: 100 }],
  };
  const w = pickAccountWindow(account);
  assert.equal(w.limit, 1000);
  assert.equal(w.used, 100);
});

test("autoclaw-cn：两种口径都取不到时仍为 null（不把不知道写成 0）", () => {
  const noBalance = {
    provider: "autoclaw-cn",
    alias: "账号A",
    user: "user-1",
    balance: "9,978 积分",
    windows: [
      { name: "每日签到", used: 0, remaining: 100, display: "今日已签 ✓ +200" },
      { name: "活动积分", used: 0, remaining: 100, display: "剩 1,800（2 个活动）" },
    ],
  };
  assert.equal(pickAccountWindow(noBalance), null);
  const board = buildQuotaBoard({ data: [noBalance] });
  const row = board.providers[0].accounts[0];
  assert.equal(row.limit, null);
  assert.equal(row.used, null);
  assert.equal(row.pct, null);
  assert.equal(board.providers[0].unresolvable, 1);
  assert.ok(row.note.includes("余额 9,978 积分"));

  // 有窗口但 spent 缺失：主口径不可用，又没有「本轮消耗」可兜底
  const noSpent = { provider: "autoclaw-cn", windows: [{ name: "积分余额", unit: "积分", balance: 4321 }] };
  assert.equal(pickAccountWindow(noSpent), null);

  // 只有「本轮消耗」、没有积分余额：走兜底
  const onlyRound = { provider: "autoclaw-cn", windows: [{ name: "本轮消耗", amount: 500, limit: 5000 }] };
  assert.deepEqual(pickAccountWindow(onlyRound), { used: 500, limit: 5000, unit: "credits", resetsAt: "" });
});

test("autoclaw-cn：主口径与兜底以账号为单位——有积分余额的用主口径，只有本轮消耗的走兜底", () => {
  const board = buildQuotaBoard({
    data: [
      {
        provider: "autoclaw-cn",
        alias: "账号A",
        user: "user-1",
        windows: [{ name: "积分余额", used: 0, remaining: 100, unit: "积分", balance: 900, spent: 100 }],
      },
      {
        provider: "autoclaw-cn",
        alias: "账号B",
        user: "user-2",
        windows: [{ name: "本轮消耗", used: 5, remaining: 95, amount: 50, limit: 950 }],
      },
    ],
  });
  const p = board.providers[0];
  // 账号A 走主口径 1000 / 100；账号B 走兜底 950 / 50
  assert.equal(p.count, 2);
  assert.equal(p.unresolvable, 0);
  assert.equal(p.limit, 1950);
  assert.equal(p.used, 150);
  assert.equal(p.remaining, 1800);
});

test("dumate：Points 窗口缺 limit 时返回 null，保留网关原文", () => {
  const account = { provider: "dumate", windows: [{ name: "Points", used: 100, display: "no points left" }] };
  assert.equal(pickAccountWindow(account), null);
  const board = buildQuotaBoard({ data: [account] });
  assert.equal(board.providers[0].accounts[0].note, "no points left");
  assert.equal(board.providers[0].unresolvable, 1);
});

test("pickAccountWindow：无匹配窗口返回 null", () => {
  assert.equal(pickAccountWindow({ provider: "unknown-p", windows: [] }), null);
  assert.equal(pickAccountWindow({ provider: "trae-cn", windows: [{ name: "别的", limit: 100 }] }), null);
});

test("progressColor 三档", () => {
  assert.equal(progressColor(50), "ok");
  assert.equal(progressColor(60), "ok");
  assert.equal(progressColor(61), "warn");
  assert.equal(progressColor(90), "warn");
  assert.equal(progressColor(90.5), "danger");
});

test("buildQuotaBoard：lastSeen 按 provider+user 填「最近请求」", () => {
  const lastSeen = new Map([
    ["trae-cn|user-1001", "2026-11-26T10:00:00+08:00"],
    ["trae-cn|账号甲", "2026-11-26T12:30:00+08:00"],
  ]);
  const board = buildQuotaBoard(
    {
      data: [
        {
          provider: "trae-cn",
          name: "Trae CN",
          alias: "账号A",
          user: "user-1001",
          windows: [{ name: "Credits", amount: 100, limit: 2400, unit: "credits" }],
        },
        {
          provider: "trae-cn",
          name: "Trae CN",
          alias: "账号乙",
          user: "账号甲",
          windows: [{ name: "Credits", amount: 200, limit: 3600, unit: "credits" }],
        },
        {
          provider: "qwenwork",
          name: "QwenWork",
          alias: "没人用",
          user: "user-2@example.com",
          windows: [],
          balance: "400 credits (monthly 100 · long-term 300)",
        },
      ],
    },
    lastSeen,
  );
  const trae = board.providers.find((p) => p.provider === "trae-cn");
  // 供应商行取各账号最晚的一次
  assert.equal(trae.lastAt, "2026-11-26T12:30:00+08:00");
  const mother = trae.accounts.find((a) => a.account === "账号A");
  assert.equal(mother.lastAt, "2026-11-26T10:00:00+08:00");
  const qwen = board.providers.find((p) => p.provider === "qwenwork");
  assert.equal(qwen.lastAt, "");
  assert.equal(qwen.accounts[0].lastAt, "");
});

test("buildQuotaBoard：供应商聚合 = 各账号相加，排序稳定", () => {
  const board = buildQuotaBoard({
    data: [
      {
        provider: "trae-cn",
        name: "Trae CN",
        alias: "账号B",
        windows: [{ name: "Credits", amount: 300, limit: 3600, unit: "credits" }],
      },
      {
        provider: "trae-cn",
        name: "Trae CN",
        alias: "账号A",
        windows: [{ name: "Credits", amount: 100, limit: 2400, unit: "credits" }],
      },
      {
        provider: "qwenwork",
        name: "QwenWork",
        alias: "账号C",
        windows: [],
        balance: "400 credits (monthly 100 · long-term 300)",
      },
    ],
  });
  assert.equal(board.providers.length, 2);
  const trae = board.providers.find((p) => p.provider === "trae-cn");
  assert.equal(trae.limit, 6000);
  assert.equal(trae.used, 400);
  assert.equal(trae.remaining, 5600);
  assert.ok(Math.abs(trae.pct - (400 / 6000) * 100) < 1e-9);
  // 账号按名称排序
  assert.equal(trae.accounts[0].account, "账号A");
  assert.equal(trae.accounts[1].account, "账号B");
  const qwen = board.providers.find((p) => p.provider === "qwenwork");
  assert.equal(qwen.limit, 400);
  assert.equal(qwen.used, 0);
});

test("accountAliases：provider|user → 别名（无别名/空别名不收录，回退原始名）", () => {
  const map = accountAliases({
    data: [
      { provider: "trae-cn", user: "user-1", alias: "账号A" },
      { provider: "trae-cn", user: "user-2", alias: "" },
      { provider: "codearts", user: "user-3" },
      // 同名别名在不同供应商下是不同账号，不能互相覆盖
      { provider: "raccoon", user: "user-1", alias: "账号B" },
    ],
  });
  assert.equal(map.get("trae-cn|user-1"), "账号A");
  assert.equal(map.get("raccoon|user-1"), "账号B");
  assert.equal(map.has("trae-cn|user-2"), false);
  assert.equal(map.has("codearts|user-3"), false);
  // 非法输入不抛异常
  assert.equal(accountAliases(null).size, 0);
  assert.equal(accountAliases({ data: "not-an-array" }).size, 0);
});
