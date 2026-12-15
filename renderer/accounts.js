'use strict';
function setupAccountDropdown(resetTilt) {
  const api = window.floatball;
  const trigger = document.getElementById('codex');
  const menu = document.getElementById('accounts');
  const list = document.getElementById('account-list');
  const status = document.getElementById('account-status');
  let pending = false, switching = false, timer, updated = 0;

  function feedback(text = '', error = false) {
    status.hidden = !text;
    status.textContent = text;
    status.classList.toggle('error', error);
  }
  function close() {
    clearTimeout(timer);
    menu.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
  }
  function render(accounts) {
    list.replaceChildren();
    for (const account of accounts) {
      const row = document.createElement('button');
      row.className = 'account-option';
      row.disabled = account.active || !account.enabled;
      row.setAttribute('aria-current', String(account.active));
      const info = document.createElement('span');
      const email = document.createElement('strong');
      email.textContent = account.user;
      row.title = account.active || !account.enabled ? account.user :
        account.user + ' · 切换成功后自动重启 Codex';
      const plan = document.createElement('small');
      plan.textContent = 'ChatGPT ' + ({prolite:'Pro Lite', plus:'Plus', pro:'Pro'}[account.plan] || account.plan);
      info.append(email, plan);
      const action = document.createElement('span');
      action.textContent = account.active ? '✓ 当前登录' : account.enabled ? '切换并重启' : '不可用';
      row.append(info, action);
      row.onclick = () => load(account.user);
      list.append(row);
    }
  }
  async function load(user) {
    if (pending) return;
    pending = true;
    switching = !!user;
    list.inert = true;
    feedback(user ? '正在切换登录…' : '正在读取账号…');
    try {
      const result = user ? await api.switchCodex(user) : await api.getCodexAccounts();
      if (result.accounts) render(result.accounts);
      updated = result.error ? 0 : Date.now();
      if (result.error) feedback(result.error, true);
      else if (!result.accounts.length) feedback('请先在 Magpie 中添加 ChatGPT 账号。');
      else if (user) {
        feedback(result.restarted ? '已切换，Codex 已重启' : '已是当前账号');
        timer = setTimeout(close, 950);
      } else feedback();
    } catch {
      updated = 0;
      feedback('读取失败，请检查 Magpie 后重新展开。', true);
    } finally {
      pending = switching = false;
      list.inert = false;
    }
  }
  function open() {
    clearTimeout(timer);
    resetTilt();
    menu.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    if (!pending && (!list.childElementCount || Date.now() - updated > 10000)) load();
    else if (!pending) feedback();
  }
  api.onCodexRestarting(() => feedback('账号已切换，正在重启 Codex…'));
  trigger.onclick = () => menu.hidden ? open() : close();
  api.onAccountDropdown(show => show ? open() : close());
  document.addEventListener('pointerdown', e => {
    if (!menu.hidden && !menu.contains(e.target) && !trigger.contains(e.target)) close();
  }, true);
  window.addEventListener('blur', close);
  window.addEventListener('keydown', e => {
    if (menu.hidden) {
      if (e.target === trigger && e.key === 'ArrowDown') open();
      else return;
    }
    if (e.key === 'Escape') {
      e.stopImmediatePropagation();
      close();
      trigger.focus();
    } else if (!switching && ['ArrowDown','ArrowUp'].includes(e.key)) {
      e.preventDefault();
      const options = [...list.querySelectorAll('button:enabled')];
      const i = options.indexOf(document.activeElement);
      const next = e.key === 'ArrowDown' ? i + 1 : (i <= 0 ? options.length : i) - 1;
      options[next % options.length]?.focus();
    }
  });
}
