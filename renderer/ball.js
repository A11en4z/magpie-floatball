(function () {
  const CIRC = 2 * Math.PI * 27;
  const ballEl = document.getElementById('ball');
  const ring = document.getElementById('ring');
  const pct = document.getElementById('pct');
  ring.style.strokeDasharray = String(CIRC);

  let dragging = false;
  let raf = 0;

  function worstWindow(quotas) {
    let worst = null;
    for (const q of quotas || []) {
      for (const w of q.windows || []) {
        if (w.aside || typeof w.used !== 'number') continue;
        if (!worst || w.used > worst.used) {
          worst = { used: w.used, provider: q.name, user: q.user, window: w.name };
        }
      }
    }
    return worst;
  }

  function level(v) {
    if (v >= 85) return 'high';
    if (v >= 60) return 'mid';
    return 'low';
  }

  function render(snap) {
    document.body.style.setProperty('--ball-size', (snap.ballSize ?? 64) + 'px');
    document.body.dataset.i = String(snap.theme ?? 0);
    const w = worstWindow(snap.quotas);
    const v = w ? Math.max(0, Math.min(100, w.used)) : null;
    ring.style.strokeDashoffset = String(CIRC * (1 - (v == null ? 0 : v) / 100));
    pct.textContent = v == null ? '–' : String(Math.round(v));
    ballEl.className = 'ball ' + (v == null ? 'none' : level(v));
    ballEl.setAttribute(
      'aria-label',
      w
        ? w.provider + (w.user ? ' · ' + w.user : '') + '\n' + w.window + ' 已用 ' + Math.round(v) + '%'
        : 'Magpie：暂无额度读数',
    );
  }

  let hoverTimer;
  function cancelHover() {
    clearTimeout(hoverTimer);
    hoverTimer = null;
  }
  ballEl.addEventListener('mouseenter', (e) => {
    cancelHover();
    if (dragging || e.buttons) return;
    hoverTimer = setTimeout(() => {
      hoverTimer = null;
      if (!dragging) window.floatball.showPanel();
    }, 1000);
  });
  ballEl.addEventListener('mouseleave', cancelHover);
  ballEl.addEventListener('mousedown', (e) => {
    cancelHover();
    if (e.button !== 0) return;
    dragging = true;
    window.floatball.dragStart();
    e.preventDefault();
  });

  window.addEventListener('mousemove', () => {
    if (!dragging || raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      window.floatball.dragMove();
    });
  });

  window.addEventListener('mouseup', (e) => {
    if (!dragging || e.button !== 0) return;
    dragging = false;
    window.floatball.dragEnd();
  });

  document.addEventListener('mouseleave', () => {
    if (!dragging) return;
    dragging = false;
    window.floatball.dragCancel();
  });

  ballEl.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    window.floatball.menu();
  });

  window.floatball.onSnapshot(render);
  window.floatball.getSnapshot().then(render);
})();
