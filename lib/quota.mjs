// 额度口径层：把网关 /v1/magpie/quotas 的原始数据映射为两页用的标准结构。
// 纯函数，无 IO，便于单测。
//
// 口径（用户裁决）：
// - trae-cn / raccoon / minimax-code：取名为 Credits 的窗口；raccoon 的 "Daily pool" 忽略。
// - codearts：取名为「总积分」的窗口（已含基础+赠送，不叠加）。
// - qwenwork：无数字窗口，从 balance 文字解析：总量 = monthly + long-term，已用 = 总量 - 剩余。
// - dumate：取名为 Points 的窗口；该窗口没有 amount，已用 = limit × used%（used 是百分比）。
// - autoclaw-cn：主口径取「积分余额」窗口：总量 = balance + spent，已用 = spent；
//   该窗口缺失、或 balance / spent 不全时，按账号回退到「本轮消耗」窗口（amount / limit）。
//   另把 积分余额 / 每日签到 / 活动积分 的原文拼进账号行 note。
// - 供应商行 = 各账号相加；未使用 = 总量 - 已使用；进度条色：≤60% 绿、60–90% 橙、>90% 红。

const CREDITS_PROVIDERS = new Set(["trae-cn", "raccoon", "minimax-code"]);
// 窗口名固定、直接取 limit / amount（或 limit × used%）的供应商
const FIXED_WINDOW_PROVIDERS = new Map([["dumate", /^points$/i]]);

// ---- autoclaw-cn 附加信息 ----
// 「积分余额」没有 display，只有数字 balance + unit；其余两个窗口取 display。
// 顺序固定，与网关返回顺序一致。
const AUTOCLAW_NOTE_WINDOWS = ["积分余额", "每日签到", "活动积分"];

// ---- autoclaw-cn 主口径窗口 ----
// 「积分余额」：总量 = balance + spent，已用 = spent（spent 是当日消耗）。
// 该窗口的 used / remaining 是占位值（恒 0 / 100），不能当已用与未使用。
// balance 或 spent 缺失时返回 null——不把「不知道」写成 0，交给「本轮消耗」兜底。
function autoclawBalanceWindow(account) {
  const windows = Array.isArray(account?.windows) ? account.windows : [];
  const w = windows.find((x) => text(x?.name) === "积分余额");
  if (!w) return null;
  const balance = w?.balance;
  const spent = w?.spent;
  if (balance == null || spent == null || balance === "" || spent === "") return null;
  const limit = Number(balance) + Number(spent);
  if (!Number.isFinite(limit) || limit <= 0) return null;
  // 合成成与其它窗口同形（limit / amount），交给下面的通用折算
  return { name: "积分余额", limit, amount: Number(spent), unit: text(w?.unit) || "积分", resetsAt: "" };
}

function autoclawNote(account) {
  const windows = Array.isArray(account?.windows) ? account.windows : [];
  const parts = [];
  for (const name of AUTOCLAW_NOTE_WINDOWS) {
    const w = windows.find((x) => text(x?.name) === name);
    if (!w) continue;
    const s = text(w?.display) || (w?.balance != null ? `${number(w.balance)} ${text(w?.unit)}`.trim() : "");
    if (s) parts.push(`${name}：${s}`);
  }
  return parts.join(" · ");
}

function number(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function text(value) {
  return value == null ? "" : String(value).trim();
}

// ---- qwenwork 余额文字解析 ----
// 样例："400 credits (monthly 100 · long-term 300)"
// 返回 { remaining, limit, monthly, longTerm } 或 null（解析失败时退回纯文字显示）。
export function parseQwenWorkBalance(balance) {
  const s = text(balance);
  if (!s) return null;
  const rem = s.match(/([\d.]+)\s*credits?/i);
  const monthly = s.match(/monthly\s*([\d.]+)/i);
  const longTerm = s.match(/long[- ]term\s*([\d.]+)/i);
  if (!rem || !monthly || !longTerm) return null;
  const remaining = number(rem[1]);
  const limit = number(monthly[1]) + number(longTerm[1]);
  if (limit <= 0) return null;
  return { remaining, limit, monthly: number(monthly[1]), longTerm: number(longTerm[1]) };
}

// ---- 单账号窗口挑选 ----
// 返回 { used, limit }（绝对量），供进度条与三列数值使用；失败返回 null。
export function pickAccountWindow(account) {
  const provider = text(account?.provider);
  const windows = Array.isArray(account?.windows) ? account.windows : [];
  let win = null;
  if (provider === "codearts") {
    win = windows.find((w) => text(w?.name) === "总积分") || null;
  } else if (provider === "qoder-team") {
    // Qoder Teams 有三层窗口：Total credits / Credits / Add-on credits。
    // 实测 Total 恒等于 Credits + Add-on，是聚合窗口——只取 Total，绝不叠加；
    // 个别账号没有 Total（配额耗尽时网关只给 Credits），回退 Credits。
    win =
      windows.find((w) => /^total credits$/i.test(text(w?.name))) ||
      windows.find((w) => /^credits$/i.test(text(w?.name))) ||
      null;
  } else if (CREDITS_PROVIDERS.has(provider)) {
    win = windows.find((w) => /^credits$/i.test(text(w?.name))) || null;
  } else if (provider === "autoclaw-cn") {
    // 主口径：积分余额（总量 = balance + spent，已用 = spent）
    win = autoclawBalanceWindow(account);
    // 兜底：积分余额缺失 / balance 或 spent 不全时，退回「本轮消耗」
    if (!win) win = windows.find((w) => text(w?.name) === "本轮消耗") || null;
  } else if (FIXED_WINDOW_PROVIDERS.has(provider)) {
    win = windows.find((w) => FIXED_WINDOW_PROVIDERS.get(provider).test(text(w?.name))) || null;
  }
  if (win) {
    const limit = number(win.limit);
    if (limit > 0) {
      // used 字段是百分比；绝对已用 = amount（窗口自己的用量计数）。
      // 无 amount 时按 limit*(used/100) 折算。
      const amount = win.amount != null ? number(win.amount) : (limit * number(win.used)) / 100;
      return { used: amount, limit, unit: text(win.unit) || "credits", resetsAt: text(win.resetsAt) };
    }
  }
  // qwenwork：解析 balance 文字
  if (provider === "qwenwork") {
    const parsed = parseQwenWorkBalance(account?.balance);
    if (parsed) {
      return {
        used: Math.max(0, parsed.limit - parsed.remaining),
        limit: parsed.limit,
        unit: "credits",
        resetsAt: "",
        note: text(account?.balance),
      };
    }
  }
  return null;
}

// ---- 进度条颜色 ----
export function progressColor(pct) {
  if (pct > 90) return "danger";
  if (pct > 60) return "warn";
  return "ok";
}

// ---- 账号行 ----
function accountRow(account, lastSeen) {
  const provider = text(account?.provider);
  const user = text(account?.user);
  const win = pickAccountWindow(account);
  const row = {
    provider,
    providerName: text(account?.name) || provider,
    account: text(account?.alias) || user,
    user,
    plan: text(account?.plan),
    limit: null,
    used: null,
    remaining: null,
    pct: null,
    resetsAt: "",
    lastAt: (lastSeen && lastSeen.get(`${provider}|${user}`)) || "",
    note: "",
  };
  if (win) {
    row.limit = win.limit;
    row.used = win.used;
    row.remaining = Math.max(0, win.limit - win.used);
    row.pct = (win.used / win.limit) * 100;
    row.resetsAt = win.resetsAt || "";
    row.note = win.note || "";
    if (provider === "autoclaw-cn") row.note = autoclawNote(account);
  } else {
    // 无可解析窗口：优先显示网关给的原文（windows[].display），再回退 balance 文字，
    // 最后才是兜底提示。前端显示原文且不画进度条。
    // 「不知道」不写成 0：某账号缺 limit 字段时只显示原文，不参与供应商汇总。
    const display = (Array.isArray(account?.windows) ? account.windows : [])
      .map((w) => text(w?.display))
      .find(Boolean);
    row.note = display || text(account?.balance) || "无可解析额度窗口";
    // autoclaw-cn：即使算不出数值，也把余额等信息带出来（积分余额可能就是唯一有数字的窗口）
    if (provider === "autoclaw-cn") {
      const extra = autoclawNote(account);
      if (extra) row.note = text(account?.balance) ? `${extra} · 余额 ${text(account.balance)}` : extra;
    }
  }
  return row;
}

// ---- 别名索引：quotas 原始数据 → Map<"provider|user", 别名> ----
// 用途：自定义区间读 usage.jsonl，流水里只有 providerAccount（原始账号），没有别名；
// 别名只存在于 quotas 的 alias 字段。键必须带 provider——同一个别名（如「账号A」）
// 在多家供应商下是不同账号，只按账号名做键会串行。
// 没设别名（空串/缺失）时不收录，调用方自然回退原始账号名。
export function accountAliases(quotasBody) {
  const map = new Map();
  const data = Array.isArray(quotasBody?.data) ? quotasBody.data : [];
  for (const account of data) {
    const provider = text(account?.provider);
    const user = text(account?.user);
    const alias = text(account?.alias);
    if (!provider || !user || !alias) continue;
    map.set(`${provider}|${user}`, alias);
  }
  return map;
}

// ---- 主入口：quotas 原始数据 → { providers: [...] } ----
// providers 按名称排序，账号按名称排序；供应商行 = 各账号相加（仅对可解析账号）。
// lastSeen: Map<"provider|user", ISO>，来自 usage.jsonl，用于「最近请求」列。
export function buildQuotaBoard(quotasBody, lastSeen) {
  const data = Array.isArray(quotasBody?.data) ? quotasBody.data : [];
  const byProvider = new Map();
  for (const account of data) {
    const row = accountRow(account, lastSeen);
    if (!byProvider.has(row.provider)) {
      byProvider.set(row.provider, {
        provider: row.provider,
        providerName: row.providerName,
        accounts: [],
        limit: 0,
        used: 0,
        count: 0,
        unresolvable: 0,
      });
    }
    byProvider.get(row.provider).accounts.push(row);
  }
  const providers = [...byProvider.values()].map((p) => {
    p.accounts.sort((a, b) => a.account.localeCompare(b.account, "zh-Hans-CN"));
    for (const a of p.accounts) {
      if (a.limit != null) {
        p.limit += a.limit;
        p.used += a.used;
        p.count += 1;
      } else {
        p.unresolvable += 1;
      }
    }
    if (p.limit > 0) {
      p.remaining = Math.max(0, p.limit - p.used);
      p.pct = (p.used / p.limit) * 100;
    } else {
      p.remaining = null;
      p.pct = null;
    }
    // 供应商的「最近请求」= 其下各账号里最晚的一次
    p.lastAt = p.accounts.reduce((m, a) => (a.lastAt > m ? a.lastAt : m), "");
    return p;
  });
  providers.sort((a, b) => a.providerName.localeCompare(b.providerName, "zh-Hans-CN"));
  return { providers, generatedAt: new Date().toISOString() };
}
