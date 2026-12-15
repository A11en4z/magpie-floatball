'use strict';
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { resolveBin, mapQuota } = require('./magpie');
const run = promisify(execFile);

async function command(args) {
  const { stdout } = await run(resolveBin(), args, {
    windowsHide: true, timeout: 30000, maxBuffer: 2 * 1024 * 1024, encoding: 'utf8',
  });
  return stdout;
}

function codexAccounts(invoke = command) {
  let switching = false;
  async function list() {
    const rows = JSON.parse(await invoke(['accounts', 'codex', '--json'])) ?? [];
    return rows.filter(a => a.agent === 'codex' && typeof a.user === 'string' && a.user.trim())
      .map(a => ({
        user: a.user, plan: a.plan || '', active: a.active === true,
        enabled: a.on !== false && !/^(?:-|next$)|[\x00-\x1f]/i.test(a.user),
      }));
  }
  async function select(user, restart) {
    if (switching) return {error:'正在切换账号，请稍候。'};
    switching = true;
    try {
      const matches = (await list()).filter(a => a.user === user);
      if (matches.length !== 1 || !matches[0].enabled)
        return {error:'账号不可用，请刷新列表或在 Magpie 中检查登录状态。'};
      if (!matches[0].active) await invoke(['accounts', 'switch', 'codex', user]);
      const accounts = await list();
      if (!accounts.some(a => a.user === user && a.active))
        return {accounts, error:'尚未确认切换成功，请在 Magpie 中检查当前账号。'};
      if (matches[0].active) return {accounts, changed:false};
      if (!restart) return {accounts, changed:true, restarted:false};
      try {
        await restart();
        return {accounts, changed:true, restarted:true};
      } catch {
        return {accounts, changed:true, restarted:false,
          error:'账号已切换，未确认桌面端重启。请检查 Codex 窗口，必要时手动重启。'};
      }
    } catch {
      return {error:'无法确认登录状态，请刷新列表或在 Magpie 中重新登录。'};
    } finally {
      switching = false;
    }
  }
  return {list, select};
}

async function refreshProviders(quotas, invoke = command) {
  const pending = [...new Set(quotas.map(q => q.provider).filter(id => /^[a-z0-9][a-z0-9._-]*$/i.test(id)))];
  const cards = [];
  let failed = 0;
  async function worker() {
    while (pending.length) {
      const provider = pending.shift();
      try {
        const rows = JSON.parse(await invoke(['quota', 'refresh', provider, '--json']));
        if (!Array.isArray(rows) || !rows.length) { failed++; continue; }
        const valid = rows.filter(row => row.provider === provider && !row.error).map(mapQuota);
        if (valid.length !== rows.length) failed++;
        cards.push(...valid);
      } catch {
        failed++;
      }
    }
  }
  await Promise.all([worker(), worker(), worker()]);
  return {failed, cards};
}
// The gateway may still serve its cached reading after a manual provider refresh.
function mergeReadings(gateway, candidates) {
  const same = (a, b) => a.provider === b.provider && a.user === b.user && a.plan === b.plan;
  return gateway.map(card => {
    if (gateway.some(other => other !== card && same(card, other))) return card;
    return candidates.reduce((latest, candidate) => {
      if (candidate.error || !same(card, candidate)) return latest;
      if (!(Date.parse(candidate.readAt) > (Date.parse(latest.readAt) || 0))) return latest;
      return {...candidate, name: card.name, lastServedAt: card.lastServedAt};
    }, card);
  });
}
module.exports = {codexAccounts, refreshProviders, mergeReadings};
