'use strict';
const api = window.floatball;
const get = id => document.getElementById(id);
function statusText(message, error = false) {
  get('status').textContent = message;
  get('status').classList.toggle('error', error);
}
function render(accounts) {
  const root = get('accounts');
  root.replaceChildren();
  for (const account of accounts) {
    const row = document.createElement('div');
    row.className = 'entry';
    const info = document.createElement('div');
    const email = document.createElement('strong');
    email.textContent = account.user;
    const plan = document.createElement('small');
    plan.textContent = 'ChatGPT ' + ({prolite:'Pro Lite', plus:'Plus', pro:'Pro'}[account.plan] || account.plan);
    info.append(email, plan);
    row.append(info);
    if (account.active || !account.enabled) {
      const label = document.createElement('span');
      label.className = 'current';
      label.textContent = account.active ? '当前登录' : '不可用';
      row.append(label);
    } else {
      const button = document.createElement('button');
      button.textContent = '切换登录';
      button.onclick = () => load(account.user);
      row.append(button);
    }
    root.append(row);
  }
  if (!accounts.length) root.textContent = '请先在 Magpie 中添加 ChatGPT 账号。';
}
async function load(user) {
  for (const btn of document.querySelectorAll('button:not(#close)')) btn.disabled = true;
  statusText(user ? '正在切换登录…' : '正在读取账号…');
  try {
    const result = user ? await api.switchCodex(user) : await api.getCodexAccounts();
    if (result.theme != null) document.body.dataset.i = result.theme;
    if (result.accounts) render(result.accounts);
    if (result.error) statusText(result.error, true);
    else statusText(user ? '已切换。若桌面端仍显示原账号，请重启 Codex。' : '共 ' + result.accounts.length + ' 个账号');
  } catch {
    statusText('无法读取账号，请检查 Magpie 是否运行。', true);
  } finally {
    for (const btn of document.querySelectorAll('button')) btn.disabled = false;
  }
}
get('reload').onclick = () => load();
get('close').onclick = () => window.close();
window.addEventListener('keydown', e => { if (e.key === 'Escape') window.close(); });
load();
