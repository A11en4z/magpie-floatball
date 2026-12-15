'use strict';
const { createHash } = require('node:crypto');

function plans(quotas) {
  const counts = new Map();
  const duplicates = new Map();
  return quotas.map(q => {
    const name = q.name || q.provider || '未知';
    const number = (counts.get(name) || 0) + 1;
    counts.set(name, number);
    const id = JSON.stringify([q.provider || name, q.plan, q.user]);
    const index = duplicates.get(id) || 0;
    duplicates.set(id, index + 1);
    const key = createHash('sha256').update(id + index).digest('hex');
    const plan = ({prolite:'Pro Lite', plus:'Plus', pro:'Pro'})[q.plan] || q.plan;
    const label = [name + ' ' + number, plan, q.user].filter(Boolean).join(' · ');
    const windows = q.windows.filter(w => !w.aside && !w.unlimited && Number.isFinite(w.used));
    return {key, name, number, label, windows, error: !!q.error};
  });
}

function cycle(name) {
  return ({'5 hours':'5小时','7 days':'7天','1 day':'1天',Month:'月度'})[name] || name;
}

function reading(list, prefs, cursor) {
  const mode = prefs.remaining ? '剩余' : '已用';
  const item = prefs.fixed ? list.find(p => p.key === prefs.fixed)
    : list.find(p => p.key === cursor) || list[0];
  if (!item) return {mode, title: prefs.fixed ? '所选套餐不可用' : '暂无额度读数'};
  const {name, number, label, windows, error} = item;
  const selected = prefs.cycles?.[item.key];
  const w = selected ? windows.find(w => w.name === selected)
    : windows.reduce((best, next) => !best || next.used > best.used ? next : best, null);
  const clamp = n => Math.round(Math.min(100, Math.max(0, n)));
  const value = !error && w ? clamp(prefs.remaining ? w.remaining ?? 100 - w.used : w.used) : null;
  const detail = error ? '读取异常' : !w ? '暂无读数' : mode + ' ' + value + '%';
  return {mode, name, number, value, used:w?.used, key:item.key,
    title:[label, cycle(w?.name || selected), detail].filter(Boolean).join(' · ')};
}

module.exports = {plans, reading, cycle};
