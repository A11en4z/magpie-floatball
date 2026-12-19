'use strict';
const { app, BaseWindow, BrowserWindow, Menu, ipcMain, screen, nativeTheme } = require('electron');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const magpie = require('./lib/magpie');
const {codexAccounts, refreshProviders, mergeReadings} = require('./lib/controls');

const SELFTEST = process.argv.includes('--selftest');
const nativePanelTest = SELFTEST && process.argv.includes('--native-panel');
if (SELFTEST) app.setPath('userData', path.join(__dirname, 'AIWorkSpace', 'test-profile'));
const nativeGlass =
  (!SELFTEST || nativePanelTest) && process.platform === 'win32' && Number(require('node:os').release().split('.')[2]) >= 22621;
const themeFile = path.join(app.getPath('userData'), 'theme.json');
const validTheme = (value) => [0, 1].includes(value);
function loadTheme() {
  try {
    const { theme } = JSON.parse(fs.readFileSync(themeFile, 'utf8'));
    if (theme === 3) return 1;
    if (validTheme(theme)) return theme;
  } catch {}
  return 0;
}
let theme = SELFTEST ? 0 : loadTheme();
function syncGlassAppearance() {
  if (nativeGlass) nativeTheme.themeSource = theme === 1 ? 'dark' : 'light';
}
function selectTheme(id) {
  if (!validTheme(id)) return false;
  if (!SELFTEST) {
    try {
      fs.mkdirSync(path.dirname(themeFile), { recursive: true });
      fs.writeFileSync(themeFile + '.tmp', JSON.stringify({ theme: id }));
      fs.renameSync(themeFile + '.tmp', themeFile);
    } catch {
      return false;
    }
  }
  theme = id;
  syncGlassAppearance();
  broadcast();
  return true;
}

let ballSize = 64;
const PANEL_W = 400;
const PANEL_H = 720;
const owner = Number(process.argv.find((a) => a.startsWith('--magpie-owner='))?.split('=')[1]);
const config = path.join(require('node:os').homedir(), '.config', 'magpie');
let pollMs = 60000;
let pollTimer;
let opacity = 1;
let panelTransparency = 85;

let missedChecks = 0;
function applyPluginSettings() {
  const { readSettings } = require('./lib/settings');
  const settings = readSettings(config, owner);
  if (!settings) {
    if (settings === null && ++missedChecks < 3) return true;
    app.isQuitting = true;
    app.quit();
    return false;
  }
  missedChecks = 0;
  if (ballSize !== settings.size) {
    ballSize = settings.size;
    resizeWindow(ball, ballSize, ballSize);
    settleBall(dock, { preserveTuck: true });
    broadcast();
  }
  if (settings.opacity !== opacity) {
    opacity = settings.opacity;
    ball.setOpacity(opacity);
  }
  if (settings.panelTransparency !== panelTransparency) {
    panelTransparency = settings.panelTransparency;
    syncBackdrop();
    broadcast();
  }
  if (settings.pollMs !== pollMs) {
    pollMs = settings.pollMs;
    if (pollTimer) scheduleTick();
  }
  return true;
}

function scheduleTick() {
  clearTimeout(pollTimer);
  pollTimer = setTimeout(async () => {
    pollTimer = null;
    try {
      await tick();
    } finally {
      scheduleTick();
    }
  }, pollMs);
}
const GROUPS_MS = 5 * 60 * 1000;

let ball = null;
let panel = null;
let contentHeight = PANEL_H;
let compact = false;
let compactHeight = 180;
let drag = null;

const state = {
  addr: magpie.gatewayAddr(),
  quotas: [],
  usage: { today: null, d7: null, d30: null },
  groups: [],
  errors: { quotas: '', usage: '', groups: '' },
  fetchedAt: { quotas: 0, usage: 0, groups: 0 },
};

const webPrefs = (offscreen) => ({
  preload: path.join(__dirname, 'preload.js'),
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
  offscreen: !!offscreen,
});

function posFile() {
  return path.join(app.getPath('userData'), 'position.json');
}

function loadPosition() {
  try {
    const j = JSON.parse(fs.readFileSync(posFile(), 'utf8'));
    if (Number.isFinite(j.x) && Number.isFinite(j.y)) return j;
  } catch (_) {}
  return null;
}

function savePosition() {
  if (SELFTEST || !ball || ball.isDestroyed()) return;
  try {
    const [x, y] = ball.getPosition();
    fs.mkdirSync(path.dirname(posFile()), { recursive: true });
    fs.writeFileSync(posFile(), JSON.stringify({ x, y, dock }));
  } catch (_) {}
}

function createBall(offscreen) {
  const wa = screen.getPrimaryDisplay().workArea;
  const saved = SELFTEST ? null : loadPosition();
  const area = saved ? screen.getDisplayNearestPoint(saved).workArea : wa;
  const x = saved
    ? Math.max(area.x, Math.min(saved.x, area.x + area.width - ballSize))
    : wa.x + wa.width - ballSize - 24;
  const y = saved
    ? Math.max(area.y, Math.min(saved.y, area.y + area.height - ballSize))
    : wa.y + Math.round(wa.height * 0.62);
  ball = new BrowserWindow({
    width: ballSize,
    height: ballSize,
    x,
    y,
    frame: false,
    transparent: true,
    resizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    show: false,
    backgroundColor: '#00000000',
    webPreferences: webPrefs(offscreen),
  });
  ball.setAlwaysOnTop(true, 'screen-saver');
  ball.loadFile(path.join(__dirname, 'renderer', 'ball.html'));
  if (!offscreen) {
    ball.once('ready-to-show', () => {
      if (!fullscreenActive && ball && !ball.isDestroyed()) ball.showInactive();
    });
  }
  if (!SELFTEST) ball.webContents.once('did-finish-load', () => {
    settleBall(['left', 'right'].includes(saved?.dock) ? saved.dock : null, { restoring: true });
  });
  ball.on('closed', () => {
    clearInterval(dockTimer);
    ball = null;
    if (owner && !SELFTEST && !app.isQuitting) app.quit();
  });
}

// The native material sits behind the content so its opacity cannot fade labels or controls.
let backdrop;
function syncBackdrop() {
  if (compact || !backdrop || backdrop.isDestroyed() || !panel || panel.isDestroyed()) return;
  backdrop.setBounds(panel.getBounds());
  const amount = Math.max(0, (panelTransparency - 50) / 45);
  backdrop.setOpacity(1 - 0.20 * amount);
}
function showBackdrop() {
  if (compact || !backdrop || backdrop.isDestroyed()) return;
  syncBackdrop();
  backdrop.showInactive();
}
function createPanel(offscreen) {
  const wa = screen.getPrimaryDisplay().workArea;
  const h = Math.min(PANEL_H, wa.height - 24);
  if (nativeGlass) {
    backdrop = new BaseWindow({
      width: PANEL_W, height: h, show: false, frame: false, focusable: false, skipTaskbar: true,
      alwaysOnTop: true, backgroundMaterial: 'acrylic', backgroundColor: '#00000000',
    });
    backdrop.setIgnoreMouseEvents(true);
    backdrop.setAlwaysOnTop(true, 'screen-saver');
  }
  panel = new BrowserWindow({
    width: PANEL_W,
    height: h,
    parent: backdrop,
    x: wa.x + wa.width - PANEL_W - 24,
    y: wa.y + 24,
    frame: false,
    transparent: true,
    resizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    show: false,
    backgroundColor: '#00000000',
    webPreferences: webPrefs(offscreen),
  });
  panel.setAlwaysOnTop(true, 'screen-saver');
  panel.on('move', syncBackdrop);
  panel.on('resize', syncBackdrop);
  panel.on('hide', () => { if (backdrop && !backdrop.isDestroyed()) backdrop.hide(); });
  panel.on('show', syncRoutes);
  // Inactive windows and draggable header areas may receive no DOM pointer events.
  let cursorTimer;
  function stopCursorTracking() {
    clearInterval(cursorTimer);
    cursorTimer = null;
  }
  panel.on('show', () => {
    stopCursorTracking();
    let last = null;
    panel.webContents.send('panel:cursor', null, true);
    cursorTimer = setInterval(() => {
      const point = cursorPosition();
      const { x, y, width, height } = panel.getContentBounds();
      const dx = point.x - x, dy = point.y - y;
      const inside = dx >= 0 && dy >= 0 && dx < width && dy < height;
      if (inside ? last?.x === dx && last?.y === dy : !last) return;
      last = inside ? { x: dx, y: dy } : null;
      panel.webContents.send('panel:cursor', last, true);
    }, 25);
  });
  panel.on('hide', () => {
    stopCursorTracking();
    if (!panel.webContents.isDestroyed()) {
      panel.webContents.send('accounts:dropdown', false);
      panel.webContents.send('panel:cursor', null, false);
    }
  });
  panel.on('closed', stopCursorTracking);
  panel.on('hide', stopHoverWatch);
  panel.on('closed', stopHoverWatch);
  panel.on('hide', syncRoutes);
  panel.on('closed', () => {
    stopRoutes?.();
    stopRoutes = null;
  });
  panel.loadFile(path.join(__dirname, 'renderer', 'panel.html'));
  panel.on('close', (e) => {
    if (!app.isQuitting) {
      e.preventDefault();
      panel.hide();
    }
  });
  panel.on('closed', () => {
    if (backdrop && !backdrop.isDestroyed()) backdrop.destroy();
    backdrop = null;
    panel = null;
  });
}

function resizeWindow(win, width, height) {
  win.setResizable(true);
  win.setSize(width, height);
  win.setResizable(false);
}

// Fractional DPI can round a window's reported bounds outward on every move.
// Always use the configured size, never the rounded size of the previous frame.
function moveBall(x, y) {
  ball.setBounds({ x, y, width: ballSize, height: ballSize });
}

// Keep the native window inside its display, including at shared monitor edges.
const SNAP = 16;
const PEEK = 14;
let dock = null;
let tucked = false;
let dockTimer;
let awaySince = 0;
let menuOpen = false;
let dockPanelPending = false;
let restoreOpen = false;
let releasePoint = null;
let fullscreenActive = false;
let fullscreenMonitor;

function undockBall() {
  if (!dock) return;
  clearInterval(dockTimer);
  dock = null;
  releasePoint = null;
  dockPanelPending = false;
  tuck(false);
  stopHoverWatch();
  if (!restoreOpen && panel?.isVisible()) panel.hide();
  broadcast();
}

function applyShift() {
  if (!ball || ball.isDestroyed()) return;
  const shift = tucked ? (dock === 'right' ? 1 : -1) * (ballSize - PEEK) : 0;
  ball.webContents.send('ball:shift', shift);
}

function tuck(value) {
  if (!ball || ball.isDestroyed() || tucked === value) return;
  tucked = value;
  ball.setIgnoreMouseEvents(value);
  applyShift();
}

function watchDock() {
  if (fullscreenActive) return;
  const point = cursorPosition();
  const b = ball.getBounds();
  const inside = point.y >= b.y && point.y < b.y + b.height && point.x >= b.x && point.x < b.x + b.width;
  // A stationary pointer at the drop point should not immediately wake the ball.
  if (releasePoint && (!inside || Math.hypot(point.x-releasePoint.x, point.y-releasePoint.y) > 3))
    releasePoint = null;
  const inStrip = dock === 'right' ? point.x >= b.x + b.width - PEEK : point.x < b.x + PEEK;
  const over = !releasePoint && inside &&
    (!tucked || (inStrip && Math.abs(point.y - b.y - b.height / 2) <= b.height * .4));
  if (over || drag || menuOpen) {
    awaySince = 0;
    tuck(false);
  } else if (!tucked) {
    awaySince ||= Date.now();
    if (Date.now() - awaySince >= 400) tuck(true);
  }
}

function settleBall(side, { restoring = false, preserveTuck = false } = {}) {
  clearInterval(dockTimer);
  if (!preserveTuck) tuck(false);
  const b = ball.getBounds();
  const wa = screen.getDisplayMatching(b).workArea;
  const right = wa.x + wa.width - ballSize;
  if (preserveTuck && !dock) {
    const x = Math.max(wa.x, Math.min(b.x, wa.x + wa.width - ballSize));
    const y = Math.max(wa.y, Math.min(b.y, wa.y + wa.height - ballSize));
    moveBall(x, y);
    if (panel?.isVisible()) placePanel();
    return;
  }
  const requested = restoring ? (side === 'left' || side === 'right' ? side : null) : side;
  const next = requested || (b.x <= wa.x + SNAP ? 'left' : b.x >= right - SNAP ? 'right' : null);
  if (dock && !next) undockBall();
  const entering = !restoring && !preserveTuck && !dock && !!next;
  dock = next;
  const y = Math.max(wa.y, Math.min(b.y, wa.y + wa.height - ballSize));
  moveBall(dock === 'right' ? right : dock === 'left' ? wa.x : b.x, y);
  if (restoring) {
    if (dock) {
      awaySince = 0;
      tuck(true);
      dockTimer = setInterval(watchDock, 40);
    }
    return;
  }
  if (preserveTuck) {
    if (dock) {
      awaySince = 0;
      if (tucked) {
        if (ball && !ball.isDestroyed()) ball.setIgnoreMouseEvents(true);
        applyShift();
      }
      dockTimer = setInterval(watchDock, 40);
    }
    if (panel?.isVisible()) placePanel();
    return;
  }
  if (entering) {
    restoreOpen = panel.isVisible() && !hoverWatch;
    stopHoverWatch();
    releasePoint = cursorPosition();
    dockPanelPending = true;
    broadcast();
  }
  if (dock) {
    awaySince = 0;
    dockTimer = setInterval(watchDock, 40);
  }
  if (panel?.isVisible()) placePanel();
}

function placePanel() {
  if (!ball || !panel || ball.isDestroyed() || panel.isDestroyed()) return;
  const b = ball.getBounds();
  const wa = screen.getDisplayMatching(b).workArea;
  const pw = compact ? 320 : PANEL_W;
  const ph = compact ? compactHeight : Math.min(PANEL_H, wa.height - 24, Math.max(160, contentHeight));
  const [width, height] = panel.getSize();
  if (Math.abs(width - pw) > 2 || Math.abs(height - ph) > 3) resizeWindow(panel, pw, ph);
  const centerX = b.x + b.width / 2;
  let x = centerX > wa.x + wa.width / 2 ? b.x - pw - 12 : b.x + b.width + 12;
  let y = b.y - 8;
  if (compact && dock) {
    x = dock === 'right' ? wa.x + wa.width - pw : wa.x;
    const below = b.y + b.height + 6;
    y = below + ph <= wa.y + wa.height ? below : b.y - ph - 6;
  }
  x = Math.max(wa.x, Math.min(x, wa.x + wa.width - pw));
  y = Math.max(wa.y, Math.min(y, wa.y + wa.height - ph));
  panel.setBounds({ x: Math.round(x), y: Math.round(y), width: pw, height: ph });
}

function enterFullscreenGuard() {
  if (fullscreenActive) return;
  fullscreenActive = true;
  clearInterval(dockTimer);
  dockTimer = null;
  stopHoverWatch();
  drag = null;
  if (panel && !panel.isDestroyed()) panel.hide();
  if (backdrop && !backdrop.isDestroyed()) backdrop.hide();
  if (ball && !ball.isDestroyed()) ball.hide();
}

function leaveFullscreenGuard() {
  if (!fullscreenActive) return;
  fullscreenActive = false;
  if (!ball || ball.isDestroyed()) return;
  if (dock) {
    awaySince = 0;
    clearInterval(dockTimer);
    if (!tucked) {
      tuck(true);
    } else {
      ball.setIgnoreMouseEvents(true);
      applyShift();
    }
    dockTimer = setInterval(watchDock, 40);
  }
  ball.showInactive();
}

function startFullscreenMonitor() {
  if (SELFTEST || process.platform !== 'win32') return;
  const { createFullscreenMonitor } = require('./lib/fullscreen');
  fullscreenMonitor = createFullscreenMonitor({
    parentPid: process.pid,
    excludeExes: [process.execPath],
    onChange: (active) => { if (active) enterFullscreenGuard(); else leaveFullscreenGuard(); }
  });
}

let instanceServer = null;
function holdInstancePipe() {
  if (SELFTEST) return;
  try {
    const { instancePipe } = require('./lib/settings');
    instanceServer = net.createServer(socket => socket.destroy());
    instanceServer.on('error', () => {});
    instanceServer.listen(instancePipe(config));
  } catch {}
}

function snapshot() {
  return {
    theme,
    ballSize,
    docked: !!dock,
    panelTransparency,
    native: nativeGlass,
    addr: state.addr,
    display: currentReading(),
    remaining: !!prefs.remaining,
    summary: summaryRows(plans(state.quotas), prefs),
    quotas: state.quotas,
    usage: state.usage,
    groups: state.groups,
    errors: state.errors,
    fetchedAt: state.fetchedAt,
    now: Date.now(),
  };
}

function broadcast() {
  const snap = snapshot();
  for (const w of [ball, panel]) {
    if (w && !w.isDestroyed()) w.webContents.send('snapshot', snap);
  }
}

const errText = (e) => String((e && e.message) || e || '未知错误').slice(0, 200);

async function refreshQuotas() {
  try {
    const gateway = await magpie.fetchQuotas();
    state.quotas = mergeReadings(gateway, state.quotas);
    state.errors.quotas = '';
  } catch (e) {
    state.errors.quotas = errText(e);
  }
  state.fetchedAt.quotas = Date.now();
}

async function refreshUsage() {
  const periods = [
    ['today', 'today'],
    ['d7', '7d'],
    ['d30', '30d'],
  ];
  let failed = '';
  for (const [key, period] of periods) {
    try {
      state.usage[key] = await magpie.fetchUsage(period);
    } catch (e) {
      failed = errText(e);
      state.usage[key] = null;
    }
  }
  state.errors.usage = failed;
  state.fetchedAt.usage = Date.now();
}

async function refreshGroups() {
  const r = await magpie.runGroups();
  state.groups = r.groups;
  state.errors.groups = r.ok ? '' : r.error;
  state.fetchedAt.groups = Date.now();
}

async function refreshForPanel() {
  const jobs = [refreshUsage()];
  if (!state.groups.length || Date.now() - state.fetchedAt.groups > GROUPS_MS) jobs.push(refreshGroups());
  if (Date.now() - state.fetchedAt.quotas > 30000) jobs.push(refreshQuotas());
  await Promise.all(jobs);
}

async function refreshAll() {
  await Promise.all([refreshQuotas(), refreshUsage(), refreshGroups()]);
}

async function togglePanel() {
  if (!panel || panel.isDestroyed()) return;
  if (panel.isVisible()) {
    panel.hide();
    return;
  }
  return showPanel(false);
}

const LEAVE_DELAY_MS = 250;
let hoverWatch;
let cursorPosition = () => screen.getCursorScreenPoint();

function stopHoverWatch() {
  clearInterval(hoverWatch);
  hoverWatch = undefined;
}

function containsPoint(win, point) {
  if (!win || win.isDestroyed()) return false;
  const { x, y, width, height } = win.getBounds();
  return point.x >= x && point.x < x + width && point.y >= y && point.y < y + height;
}

function watchHoverPanel() {
  stopHoverWatch();
  let leftAt = null;
  // Both native windows use screen coordinates. Allow time to cross the gap between them.
  hoverWatch = setInterval(() => {
    const point = cursorPosition();
    if (drag || (!tucked && containsPoint(ball, point)) || containsPoint(panel, point)) {
      leftAt = null;
      return;
    }
    const now = performance.now();
    leftAt ??= now;
    if (now - leftAt >= LEAVE_DELAY_MS) panel.hide();
  }, 50);
}

async function showPanel(hover) {
  if (fullscreenActive || drag || !panel || panel.isDestroyed() || panel.isVisible()) return;
  tuck(false);
  placePanel();
  showBackdrop();
  if (hover) {
    panel.showInactive();
    if (!dock || compact) watchHoverPanel();
  } else {
    panel.show();
  }
  await refreshForPanel();
  broadcast();
}

const { SUMMARY_LIMIT, plans, reading, rotationPlans, summaryRows } = require('./lib/display');
const displayFile = path.join(app.getPath('userData'), 'display.json');
let prefs = {};
if (!SELFTEST) {
  try { prefs = JSON.parse(fs.readFileSync(displayFile, 'utf8')) || {}; } catch {}
}
let cursor, rotation;
function currentReading() {
  return reading(plans(state.quotas), prefs, cursor);
}
function scheduleRotation() {
  clearInterval(rotation);
  if (!prefs.fixed && !SELFTEST) rotation = setInterval(() => advance(1), 5000);
}
function configure(change) {
  const next = {...prefs, ...change};
  if (!SELFTEST) {
    try {
      fs.mkdirSync(path.dirname(displayFile), {recursive:true});
      fs.writeFileSync(displayFile + '.tmp', JSON.stringify(next));
      fs.renameSync(displayFile + '.tmp', displayFile);
    } catch {
      require('electron').dialog.showErrorBox('悬浮球', '无法保存显示设置，请检查配置目录写入权限。');
      return false;
    }
  }
  cursor = currentReading().key;
  prefs = next;
  scheduleRotation();
  broadcast();
  return true;
}
function advance(direction) {
  const list = rotationPlans(plans(state.quotas), prefs);
  if (list.length < 2) return;
  const active = reading(list, prefs, cursor);
  const index = list.findIndex(p => p.key === active.key);
  const key = list[(Math.max(0,index) + direction + list.length) % list.length].key;
  if (prefs.fixed) return configure({fixed:key});
  cursor = key;
  ball?.webContents.send('snapshot', snapshot());
}
function displayMenu() {
  const list = plans(state.quotas);
  const active = reading(list, prefs, cursor);
  const radio = (label, checked, click) => ({label:label.replaceAll('&','&&'), type:'radio', checked, click});
  return [
    {label:active.title.replaceAll('&','&&'), enabled:false},
    {label:'额度显示', submenu:[false,true].map(remaining =>
      radio(remaining ? '剩余' : '已用', !!prefs.remaining === remaining, () => configure({remaining})))},
    {label:'切换 Codex 登录账号…', click: openAccounts},
    {label:'套餐多选（轮播 / 简约卡片）…', click: openPlanPicker},
    {label:'快速切换套餐', submenu:[
      ...(prefs.rotation ? [radio('自选轮播', true, openPlanPicker)] : []),
      radio('全部轮播（每 5 秒）', !prefs.fixed && !prefs.rotation, () => configure({fixed:null, rotation:null})),
      ...list.map(p => radio(p.label, prefs.fixed === p.key, () => configure({fixed:p.key, rotation:null})))
    ]},
  ];
}
function showMenu() {
  menuOpen = true;
  clearInterval(rotation);
  const menu = Menu.buildFromTemplate([
    ...displayMenu(),
    { type: 'separator' },
    {
      label: '外观',
      submenu: ['白色', '黑色'].map((label, id) => ({
        label,
        type: 'radio',
        checked: id === theme,
        click: () => selectTheme(id),
      })),
    },
    {
      label: '立即刷新',
      click: () => refreshFromMenu(false),
    },
    { type: 'separator' },
    {
      label: '退出悬浮球',
      click: () => {
        app.isQuitting = true;
        if (owner) return app.exit(require('./lib/settings').MANUAL_EXIT);
        app.quit();
      },
    },
  ]);
  menu.once('menu-will-close', () => { menuOpen = false; scheduleRotation(); });
  menu.popup({ window: ball && !ball.isDestroyed() ? ball : undefined });
}

let watchingRoutes = false;
let stopRoutes;
function syncRoutes() {
  if (!panel || panel.isDestroyed()) return;
  if (!watchingRoutes || !panel.isVisible()) {
    stopRoutes?.();
    stopRoutes = null;
    panel.webContents.send('routes:data', { stop: true });
  } else if (!stopRoutes) {
    stopRoutes = require('./lib/routes').subscribe(magpie.baseUrl(), (data) => {
      if (panel && !panel.isDestroyed()) panel.webContents.send('routes:data', data);
    });
  }
}

let picker;
function openPlanPicker() {
  if (picker && !picker.isDestroyed()) return picker.focus();
  const area = screen.getDisplayMatching(ball.getBounds()).workArea;
  const width = Math.min(480, area.width), height = Math.min(550, area.height);
  picker = new BrowserWindow({
    width, height, useContentSize: true, minWidth: 380, minHeight: 320,
    x: Math.round(area.x + (area.width - width) / 2),
    y: Math.round(area.y + (area.height - height) * .38),
    autoHideMenuBar: true, alwaysOnTop: true, show: false,
    backgroundColor: theme ? '#040805' : '#f7f8fb', webPreferences: webPrefs(SELFTEST),
  });
  picker.setMenu(null);
  picker.once('closed', () => { picker = null; });
  picker.once('ready-to-show', () => { if (!SELFTEST) picker?.show(); });
  return picker.loadFile(path.join(__dirname, 'renderer', 'picker.html'));
}

let refreshTask;
function refreshFromMenu(onlyQuotas) {
  if (refreshTask) return refreshTask;
  refreshTask = (async () => {
    if (!state.quotas.length) await refreshQuotas();
    const {failed, cards} = await refreshProviders(state.quotas);
    if (onlyQuotas) await refreshQuotas();
    else await refreshAll();
    state.quotas = mergeReadings(state.quotas, cards);
    broadcast();
    if (state.errors.quotas || !state.quotas.length) return 'error';
    return failed || state.quotas.some(q => q.error) ? 'partial' : 'ok';
  })().catch(() => 'error').finally(() => { refreshTask = null; });
  return refreshTask;
}

function openAccounts() {
  if (!panel || panel.isDestroyed()) return;
  if (!panel.isVisible()) showPanel(false);
  panel.webContents.send('accounts:dropdown', true);
}

function registerIpc() {
  const accounts = codexAccounts(SELFTEST ? require('./lib/test-controls').mockAccounts() : undefined);
  ipcMain.handle('accounts:list', async event => {
    if (event.sender !== panel?.webContents) return;
    try { return {theme, accounts:await accounts.list()}; }
    catch { return {theme, error:'读取失败，请检查 Magpie 是否运行。'}; }
  });
  ipcMain.handle('accounts:switch', async (event, user, restart) => {
    if (event.sender !== panel?.webContents || typeof user !== 'string') return;
    const result = await accounts.select(user, restart === true ? async () => {
      if (!event.sender.isDestroyed()) event.sender.send('accounts:restarting');
      if (!SELFTEST) await require('./lib/restart-desktop').restartDesktop();
    } : undefined);
    if (result.changed && !SELFTEST) refreshQuotas().then(broadcast);
    return result;
  });
  ipcMain.handle('quota:remaining', (event, remaining) =>
    event.sender === panel?.webContents && typeof remaining === 'boolean' && configure({remaining}));
  ipcMain.handle('plans:get', event => {
    if (event.sender !== picker?.webContents) return;
    return {
      theme, rotation: prefs.fixed ? [prefs.fixed] : prefs.rotation,
      summaryLimit: SUMMARY_LIMIT, summary: prefs.summary, error: !!state.errors.quotas,
      items: plans(state.quotas).map(({key, name, number, indexInList}) => {
        const q = state.quotas[indexInList];
        const plan = ({prolite:'Pro Lite', plus:'Plus', pro:'Pro'})[q.plan] || q.plan;
        return {key, name, number, plan, user: q.user};
      }),
    };
  });
  ipcMain.handle('plans:save', (event, rotation, summary) => {
    if (event.sender !== picker?.webContents) return false;
    const keys = new Set(plans(state.quotas).map(p => p.key));
    const valid = (arr, max) => arr === null || (Array.isArray(arr) && arr.length > 0 &&
      arr.length <= max && new Set(arr).size === arr.length && arr.every(key => keys.has(key)));
    if (!valid(rotation, keys.size) || !valid(summary, SUMMARY_LIMIT)) return false;
    return configure({fixed: rotation?.length === 1 ? rotation[0] : null,
      rotation: rotation?.length > 1 ? rotation : null, summary});
  });
  ipcMain.handle('theme:set', (event, id) => event.sender === panel?.webContents && selectTheme(id));
  ipcMain.on('routes:watch', (event, on) => {
    if (event.sender !== panel?.webContents) return;
    watchingRoutes = on === true;
    syncRoutes();
  });

  ipcMain.on('panel:rendered', (event, height, mini) => {
    if (event.sender !== panel?.webContents || !Number.isFinite(height)) return;
    const changed = compact !== (mini === true);
    compact = mini === true;
    // A native acrylic window cannot rotate with the compact card.
    if (changed && backdrop && !backdrop.isDestroyed()) {
      panel.setParentWindow(compact ? null : backdrop);
      if (compact) backdrop.hide();
    }
    if (compact) compactHeight = Math.ceil(height);
    else contentHeight = Math.ceil(height);
    if (dockPanelPending && compact && dock) {
      dockPanelPending = false;
      placePanel();
      if (!panel.isVisible()) panel.showInactive();
      watchHoverPanel();
      if (!SELFTEST) refreshForPanel().then(broadcast);
    } else if (panel.isVisible()) {
      placePanel();
      if (changed && !compact) showBackdrop();
    }
  });
  ipcMain.handle('snapshot:get', () => snapshot());

  ipcMain.on('ball:drag-start', () => {
    if (!ball || ball.isDestroyed()) return;
    const p = screen.getCursorScreenPoint();
    const [x, y] = ball.getPosition();
    drag = { cx: p.x, cy: p.y, x, y, moved: false };
  });

  ipcMain.on('ball:drag-move', () => {
    if (!drag || !ball || ball.isDestroyed()) return;
    const p = screen.getCursorScreenPoint();
    const dx = p.x - drag.cx;
    const dy = p.y - drag.cy;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;
    if (!drag.moved) undockBall();
    drag.moved = true;
    moveBall(drag.x + dx, drag.y + dy);
    if (panel && !panel.isDestroyed() && panel.isVisible()) placePanel();
  });

  ipcMain.on('ball:drag-end', () => {
    if (!drag) return;
    const moved = drag.moved;
    drag = null;
    if (moved) { settleBall(); savePosition(); }
    else togglePanel();
  });

  ipcMain.on('ball:drag-cancel', () => {
    if (!drag) return;
    const moved = drag.moved;
    drag = null;
    if (moved) { settleBall(); savePosition(); }
  });

  ipcMain.on('ball:menu', showMenu);
  ipcMain.on('ball:step', (event, direction) => {
    if (event.sender !== ball?.webContents || ![1,-1].includes(direction)) return;
    advance(direction);
    scheduleRotation();
  });
  ipcMain.on('panel:show', (event) => {
    if (event.sender === ball?.webContents) showPanel(true);
  });
  ipcMain.handle('panel:refresh', event => {
    if (event.sender !== panel?.webContents) return 'error';
    return refreshFromMenu(compact);
  });
  ipcMain.on('panel:main', (event) => {
    if (event.sender !== panel?.webContents) return;
    const child = require('node:child_process').spawn(magpie.resolveBin(), [], {
      detached: true,
      windowsHide: true,
      stdio: 'ignore',
    });
    child.on('error', (e) => console.error(errText(e)));
    child.unref();
    panel.hide();
  });
  ipcMain.on('panel:close', () => {
    if (panel && !panel.isDestroyed()) panel.hide();
  });
}

async function tick() {
  await refreshQuotas();
  if (panel && !panel.isDestroyed() && panel.isVisible()) await refreshForPanel();
  broadcast();
}

async function runSelftest() {
  const errors = [];
  const rendered = new Promise((resolve) => {
    ipcMain.once('panel:rendered', () => resolve('ok'));
    setTimeout(() => resolve('timeout'), 30000);
  });
  await refreshAll();
  broadcast();
  if ((await rendered) === 'timeout') errors.push('面板 30 秒内没有完成渲染');
  const delay = (ms) => new Promise((r) => setTimeout(r, ms));
  await delay(800);
  const shots = {};
  const shoot = async (name, w) => {
    try {
      const img = await w.webContents.capturePage();
      const output = path.join(__dirname, 'AIWorkSpace', 'screens');
      fs.mkdirSync(output, { recursive: true });
      const file = path.join(output, 'selftest-' + name + '.png');
      fs.writeFileSync(file, img.toPNG());
      shots[name] = { file, width: img.getSize().width, height: img.getSize().height };
    } catch (e) {
      errors.push(name + ' 截图失败：' + errText(e));
    }
  };
  await shoot('ball', ball);

  const evaluate = (code) => panel.webContents.executeJavaScript(code);
  await checkSelections({evaluate, shoot, delay, errors});
  await checkControls({evaluate, shoot, delay, errors});
  const metrics = nativePanelTest ? {} : await checkOffscreenLayout({evaluate, shoot, delay, errors});
  return checkPanelInteractions({evaluate, shoot, delay, errors, metrics, shots});
}

async function checkControls({evaluate, shoot, delay, errors}) {
  await evaluate("document.getElementById('mode').click()");
  await delay(180);
  placePanel();
  await delay(180);
  const headerOK = await evaluate(`['codex','mode','refresh','close'].every(id => {
    const box = document.getElementById(id).getBoundingClientRect();
    return box.width > 0 && box.x >= 0 && box.right <= innerWidth;
  })`);
  if (!headerOK) errors.push('简约面板按钮布局异常');
  const count = BrowserWindow.getAllWindows().length;
  await evaluate("document.getElementById('codex').click()");
  await delay(250);
  const fits = () => evaluate(`(() => {
    const menu = document.getElementById('accounts');
    const bounds = menu.getBoundingClientRect();
    return !menu.hidden && bounds.bottom <= innerHeight && bounds.right <= innerWidth &&
      menu.querySelectorAll('.account-option').length === 2 && !!menu.querySelector('[aria-current=true]');
  })()`);
  if (!await fits() || BrowserWindow.getAllWindows().length !== count) errors.push('简约面板账号下拉异常');
  await shoot('accounts', panel);
  await evaluate("document.querySelector('.account-option button:first-child')?.click()");
  await delay(250);
  if (!await evaluate("!!document.querySelector('.account-option:last-child[aria-current=true]')"))
    errors.push('模拟切换登录失败');
  if (!await evaluate("document.getElementById('account-status').textContent === '账号已切换'"))
    errors.push('仅切换账号提示异常');
  await evaluate("document.querySelector('.account-option button:last-child')?.click()");
  await delay(250);
  if (!await evaluate("!!document.querySelector('.account-option:first-child[aria-current=true]') && document.getElementById('account-status').textContent.includes('已重启')"))
    errors.push('模拟重启提示异常');
  await shoot('switched', panel);
  await evaluate("window.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape'}))");
  if (!await evaluate("document.getElementById('accounts').hidden")) errors.push('账号下拉未收起');
  if (process.argv.includes('--test-refresh')) {
    const before = state.fetchedAt.quotas;
    await evaluate("document.getElementById('refresh').click()");
    await delay(120);
    await shoot('refreshing',panel);
    for (let i=0; i<400 && await evaluate("document.getElementById('refresh').disabled"); i++) await delay(250);
    const result = await evaluate("document.getElementById('refresh').dataset.result");
    if (before >= state.fetchedAt.quotas || result !== 'ok') errors.push('手动刷新结果 ' + result);
    await delay(200);
    await shoot('refreshed',panel);
  }
  await evaluate("document.getElementById('mode').click()");
  await delay(200);
  placePanel();
  panel.webContents.send('accounts:dropdown', true);
  await delay(250);
  if (!await fits()) errors.push('完整面板账号下拉异常');
  await shoot('accounts-full', panel);
  await evaluate("document.body.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}))");
  if (!await evaluate("document.getElementById('accounts').hidden")) errors.push('点击外部未收起账号下拉');
}

async function checkSelections({evaluate, shoot, delay, errors}) {
  const saved = {quotas:state.quotas, error:state.errors.quotas, prefs, cursor};
  state.errors.quotas = '';
  state.quotas = ['ChatGPT','ChatGPT','MiniMax','OpenCode Go','Cursor','Devin'].map((name,i) => ({
    name, provider:name, user:'account-' + (i + 1), plan:i === 0 ? 'plus' : 'pro',
    windows:[{name:'7 days', used:20+i*10, remaining:80-i*10}],
  }));
  const list = plans(state.quotas);
  configure({fixed:list[0].key, remaining:false});
  await delay(150);
  await evaluate("document.querySelector('#quota .head button').click()");
  await delay(120);
  if (!prefs.remaining || currentReading().value !== 80) errors.push('额度口径同步失败');
  await displayMenu().find(item => item.click === openPlanPicker).click();
  await delay(250);
  const edit = code => picker.webContents.executeJavaScript(code);
  const valid = await edit(`(() => {
    const r = document.querySelectorAll('[name=rotation]');
    const s = document.querySelectorAll('[name=summary]');
    if (r.length !== 6 || !r[0].checked) return false;
    r[2].click();
    for (let i = 1; i <= 5; i++) s[i].click();
    const limited = s[0].disabled;
    s[5].click();
    const unlocked = !s[0].disabled;
    s[5].click();
    return limited && unlocked;
  })()`);
  if (!valid) errors.push('套餐多选或最多五项校验失败');
  await delay(120);
  await shoot('picker', picker);
  await edit("document.getElementById('save').click()");
  await delay(200);
  if (picker) picker.destroy();
  selectTheme(1);
  await openPlanPicker();
  await delay(250);
  const restored = await edit(`Array.from(document.querySelectorAll('input'), el => Number(el.checked)).join('')`);
  if (restored !== '100111010101') errors.push('重新打开套餐选择时勾选状态错误');
  await shoot('picker-dark', picker);
  picker.destroy();
  selectTheme(0);
  const sequence = [];
  for (const direction of [1,1,-1]) { advance(direction); sequence.push(currentReading().key); }
  if (sequence.join() !== [list[2].key,list[0].key,list[2].key].join()) errors.push('自选轮播范围错误');
  await evaluate("document.getElementById('mode').click()");
  await delay(250);
  placePanel();
  await delay(120);
  const rows = await evaluate(`Array.from(document.querySelectorAll('.priority'), r =>
    [r.querySelector('b').textContent,r.querySelector('strong').textContent,r.querySelector('i').style.width])`);
  const expected = ['ChatGPT 2','MiniMax','OpenCode Go','Cursor','Devin'].map((name, i) =>
    [name, '剩余 ' + (70-i*10) + '%', (70-i*10) + '%']);
  if (JSON.stringify(rows) !== JSON.stringify(expected))
    errors.push('简约卡片自选套餐或剩余额度错误');
  if (Math.abs(panel.getSize()[1] - 236) > 2 ||
      await evaluate("document.querySelector('#today').getBoundingClientRect().bottom > innerHeight"))
    errors.push('五行简约卡片高度异常');
  await shoot('custom-summary',panel);
  for (const count of [4, 3, 2, 1]) {
    configure({summary:list.slice(1, count + 1).map(p => p.key)});
    await delay(120);
    placePanel();
    await delay(100);
    if (Math.abs(panel.getSize()[1] - (count === 4 ? 208 : 180)) > 2 ||
        await evaluate("document.querySelectorAll('.priority').length") !== count)
      errors.push('简约卡片行数或高度异常 ' + count);
  }
  configure({remaining:false});
  await delay(150);
  if (await evaluate("document.querySelector('.priority strong')?.textContent") !== '已用 30%')
    errors.push('简约卡片已用额度错误');
  await evaluate("document.getElementById('mode').click()");
  state.quotas = saved.quotas;
  state.errors.quotas = saved.error;
  prefs = saved.prefs;
  cursor = saved.cursor;
  placePanel();
  broadcast();
  await delay(250);
}

async function checkOffscreenLayout({evaluate, shoot, delay, errors}) {
  const metrics = await evaluate(`(() => {
    const quota = document.querySelector('#quota');
    const first = quota.querySelector('.pq-card');
    const count = quota.querySelectorAll('.pq-card').length;
    const copies = [];
    if (first) while (copies.length + count < 14) {
      const copy = first.cloneNode(true);
      copies.push(copy);
      quota.querySelector('.pq-foot').before(copy);
    }
    const bottom = document.querySelector('.view').getBoundingClientRect().bottom;
    const cards = Array.from(quota.querySelectorAll('.pq-card'));
    const visible = cards.filter(c => c.getBoundingClientRect().bottom <= bottom).length;
    copies.forEach(c => c.remove());
    return {visible, count, overflow: quota.scrollWidth > quota.clientWidth};
  })()`);
  if (metrics.overflow) errors.push('额度面板发生横向溢出');
  for (const page of ['usage', 'route', 'quota']) {
    const ok = await evaluate(`(() => {
      document.querySelector('[data-page="${page}"]').click();
      const section = document.getElementById('${page}');
      return !section.hidden && section.childElementCount > 0 &&
        document.querySelectorAll('section:not([hidden])').length === 1 &&
        !document.getElementById('usage').textContent.includes('按 Agent');
    })()`);
    if (!ok) errors.push('页签切换失败 ' + page);
    await delay(150);
    placePanel();
    await delay(200);
    metrics[page] = [contentHeight, panel.getSize()[1]];
    await shoot(page === 'quota' ? 'panel' : page, panel);
    const target = await evaluate(`(() => {
      const card = document.querySelector('.view section:not([hidden]) .tilt-surface');
      if (!card) return null;
      const r = card.getBoundingClientRect();
      return {x: Math.floor(r.right - 1), y: Math.round(r.top + r.height / 2)};
    })()`);
    if (target && !await evaluate("matchMedia('(prefers-reduced-motion: reduce)').matches")) {
      panel.webContents.sendInputEvent({type:'mouseMove', ...target});
      await delay(180);
      const tilt = await evaluate(`document.querySelector('.tilting')?.style.transform || ''`);
      if (!tilt.includes('perspective(800px)')) errors.push('卡片倾斜失败 ' + page);
      await shoot('tilt-' + page, panel);
      panel.webContents.sendInputEvent({type:'mouseMove', x:12, y:60});
      await delay(60);
      if (await evaluate("!!document.querySelector('.tilting')")) errors.push('卡片移出失败 ' + page);
      await delay(400);
    }
    const clipped = await evaluate(
      `document.querySelector('.view').scrollHeight - document.querySelector('.view').clientHeight > 1`,
    );
    if (
      clipped &&
      panel.getSize()[1] < PANEL_H &&
      panel.getSize()[1] < screen.getPrimaryDisplay().workArea.height - 24
    )
      errors.push('面板高度不足 ' + page);
  }

  for (const id of [1, 0]) {
    await evaluate('document.querySelectorAll("[data-theme]")[' + id + '].click()');
    await delay(180);
    placePanel();
    await delay(150);
    const value = await evaluate('document.body.dataset.i');
    if (id === 1) {
      for (const page of ['usage','route','quota']) {
        await evaluate(`document.querySelector('[data-page="${page}"]').click()`);
        await delay(160);
        placePanel();
        await delay(180);
        await shoot('black-'+page,panel);
      }
    }
    const ballValue = await ball.webContents.executeJavaScript('document.body.dataset.i');
    if (+value !== id || +ballValue !== id) errors.push('主题同步失败 ' + id);
    if (
      await evaluate(
        'document.querySelector(".view").scrollWidth > document.querySelector(".view").clientWidth',
      )
    )
      errors.push('主题横向溢出 ' + id);
    await shoot('theme-' + id, panel);
    await evaluate(`document.documentElement.style.background =
      'radial-gradient(circle at 25% 30%, #ff0055 20%, transparent 21%), linear-gradient(45deg, #00f 35%, #ffea00 35%, #00dfce 75%)';
      document.body.classList.remove('fallback');`);
    await delay(180);
    await shoot('color-' + id, panel);
    await evaluate("document.documentElement.style.background = ''; document.body.classList.add('fallback');");

    await shoot('orb-' + id, ball);
    await evaluate("document.getElementById('mode').click()");
    await delay(120);
    placePanel();
    await delay(180);
    const [cw, ch] = panel.getSize();
    if (!compact || Math.abs(cw - 320) > 2 || Math.abs(ch - compactHeight) > 2 ||
        await evaluate(`document.getElementById('summary').getBoundingClientRect().bottom > innerHeight ||
          document.body.scrollWidth > innerWidth || document.querySelectorAll('.priority').length > 5`))
      errors.push('简约面板布局异常 ' + id);
    panel.webContents.send('routes:data', { start: [], active: 0 });
    await delay(80);
    if (await evaluate("document.getElementById('live').textContent !== '路由 · 空闲'"))
      errors.push('简约路由状态异常 ' + id);
    await shoot('compact-' + id, panel);
    const usage = state.usage.today;
    const usageError = state.errors.usage;
    state.errors.usage = '';
    for (const [input, cacheRead, cacheWrite, cacheUnknown, expected] of [
      [30, 80, 10, 20, '80.00%'], [10, 0, 0, 10, '—'],
      [10, 0, 0, 0, '0.00%'], [0, 10, 0, 0, '100.00%'],
    ]) {
      state.usage.today = { calls: 1, input, cacheRead, cacheWrite, cacheUnknown, output: 100, cost: 0 };
      panel.webContents.send('snapshot', snapshot());
      await delay(45);
      const hit = await evaluate(`(() => {
        const cells = document.querySelectorAll('#today b');
        return cells.length === 4 && [...cells].every(c => c.scrollWidth <= c.clientWidth)
          ? cells[3].textContent : null;
      })()`);
      if (hit !== expected) errors.push('简约缓存命中率异常 ' + id + ' / ' + expected + ' / ' + hit);
    }
    state.usage.today = usage;
    state.errors.usage = usageError;
    panel.webContents.send('snapshot', snapshot());
    await evaluate("document.getElementById('mode').click()");
    await delay(120);
    placePanel();
    await delay(160);
    if (compact || Math.abs(panel.getSize()[0] - PANEL_W) > 2) errors.push('完整面板恢复失败 ' + id);
  }
  const [originX, originY] = ball.getPosition();
  const readDiameter = () => ball.webContents.executeJavaScript(
    "document.getElementById('ball').getBoundingClientRect().width",
  );
  const originalSize = ballSize;
  metrics.drag = {};
  placePanel();
  const initialPanelSize = panel.getSize();
  metrics.panelDrift = 0;
  for (const size of [48, 56, 64, 80]) {
    ballSize = size;
    resizeWindow(ball, size, size);
    broadcast();
    await delay(100);
    const diameter = await readDiameter();
    if (Math.abs(diameter - size * 0.91) > 0.1) errors.push('球体尺寸错误 ' + size);
    let drift = 0;
    let windowDrift = 0;
    for (let step = 1; step <= 50; step++) {
      moveBall(originX - 3 * step, originY - step);
      placePanel();
      panel.getSize().forEach((side, i) => {
        metrics.panelDrift = Math.max(metrics.panelDrift, Math.abs(side - initialPanelSize[i]));
      });
      await delay(16);
      for (const side of ball.getSize()) windowDrift = Math.max(windowDrift, Math.abs(side - size));
      drift = Math.max(drift, Math.abs((await readDiameter()) - diameter));
    }
    metrics.drag[size] = { drift, windowDrift };
    if (windowDrift > 2) errors.push('拖动时窗口尺寸异常 ' + size + ' / ' + windowDrift);
    if (drift > 0.1) errors.push('拖动时球体直径变化 ' + size + ' / ' + drift);
  }
  if (metrics.panelDrift > 2) errors.push('拖动时面板尺寸异常 ' + metrics.panelDrift);
  ballSize = originalSize;
  resizeWindow(ball, ballSize, ballSize);
  broadcast();
  moveBall(originX, originY);
  await delay(120);
  return metrics;
}

async function checkPanelInteractions({evaluate, shoot, delay, errors, metrics, shots}) {
  const outside = { x: -10000, y: -10000 };
  cursorPosition = () => outside;
  async function verifyPanelTilt(opening) {
    const restoreCursor = cursorPosition;
    for (const mini of [false, true]) {
      const name = opening + (mini ? '-compact' : '-full');
      if (mini) {
        await evaluate("document.getElementById('mode').click()");
        await delay(250);
      }
      const target = await evaluate(`(() => {
        const el = document.querySelector('.view section:not([hidden]) .tilt-surface');
        const rect = document.body.classList.contains('compact')
          ? document.documentElement.getBoundingClientRect() : el?.getBoundingClientRect();
        return rect && {x: Math.round(rect.width * .85 + rect.left), y: Math.round(rect.top + rect.height * .28)};
      })()`);
      if (!target) { errors.push(name + ' 无测试卡片'); continue; }
      cursorPosition = () => {
        const bounds = panel.getContentBounds();
        return { x: bounds.x + target.x, y: bounds.y + target.y };
      };
      await delay(200);
      broadcast();
      await delay(220);
      const selector = mini ? 'body.compact' : '.view section:not([hidden]) .tilt-surface > *';
      const matrix = () => evaluate(`(() => {
        const item = document.querySelector('${selector}');
        const m = new DOMMatrix(getComputedStyle(item).transform);
        return [m.m13, m.m23, m.m43];
      })()`);
      const [x, y, depth] = await matrix();
      if (Math.abs(x) < .03 || Math.abs(y) < .03 || depth >= 0) errors.push(name + ' 双轴倾斜失败');
      await shoot(name, panel);
      if (mini) {
        if (backdrop?.isVisible()) errors.push(name + ' 磨砂窗口仍可见');
        const image = await panel.webContents.capturePage();
        const {width, height} = image.getSize();
        const pixels = image.toBitmap();
        const alpha = (x, y) => pixels[(y * width + x) * 4 + 3];
        const mid = Math.floor(height / 2);
        if (alpha(1, mid) !== 0 || alpha(0, 0) !== 0 || !alpha(Math.floor(width / 2), mid))
          errors.push(name + ' 卡片外部透明度异常');
      }
      cursorPosition = () => center(ball);
      await delay(500);
      if ((await matrix()).some(v => Math.abs(v) > .001)) errors.push(name + ' 未回正');
      if (mini) openAccounts();
      else await evaluate("document.getElementById('codex').click()");
      await delay(350);
      if (!await evaluate(`(() => {
        const buttons = [...document.querySelectorAll('.account-option button')];
        return buttons.length === 2 && buttons.every(button => {
          const r = button.getBoundingClientRect();
          return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === button;
        });
      })()`)) errors.push(name + ' 账号下拉无法点选');
      await shoot('dropdown-' + name, panel);
      await evaluate("document.getElementById('codex').click()");
    }
    await evaluate("document.getElementById('mode').click()");
    await delay(250);
    if (backdrop && !backdrop.isVisible()) errors.push(opening + ' 完整面板磨砂未恢复');
    cursorPosition = restoreCursor;
  }
  const click = { before: panel.isVisible(), after: false };
  ball.webContents.sendInputEvent({ type: 'mouseDown', x: 32, y: 32, button: 'left', clickCount: 1 });
  ball.webContents.sendInputEvent({ type: 'mouseUp', x: 32, y: 32, button: 'left', clickCount: 1 });
  await delay(1500);
  click.after = panel.isVisible();
  if (click.before === click.after) errors.push('点击悬浮球没有切换面板显示状态');

  await verifyPanelTilt('click');
  panel.hide();
  const pointer = (type, buttons = 0) =>
    ball.webContents.executeJavaScript(
      "document.getElementById('ball').dispatchEvent(new MouseEvent('" +
        type +
        "', {buttons:" +
        buttons +
        '}))',
    );
  await pointer('mouseenter');
  await delay(500);
  await pointer('mouseleave');
  await delay(650);
  if (panel.isVisible()) errors.push('移开鼠标后误展开');
  await pointer('mouseenter', 1);
  await delay(1100);
  if (panel.isVisible()) errors.push('拖动时误展开');
  function center(win) {
    const { x, y, width, height } = win.getBounds();
    return { x: x + width / 2, y: y + height / 2 };
  };
  cursorPosition = () => center(ball);
  await pointer('mouseenter');
  await delay(850);
  if (panel.isVisible()) errors.push('悬停不足一秒时误展开');
  await delay(400);
  if (!panel.isVisible()) errors.push('悬停一秒后未展开');
  await pointer('mouseleave');
  await pointer('mouseenter');
  await delay(1150);
  if (!panel.isVisible()) errors.push('重复悬停收起了面板');
  await pointer('mouseleave');
  cursorPosition = () => outside;
  await delay(150);
  cursorPosition = () => center(panel);
  await delay(450);
  if (!panel.isVisible()) errors.push('从悬浮球进入面板时误收起');
  selectTheme(1);
  await delay(150);
  await verifyPanelTilt('hover');
  cursorPosition = () => outside;
  await delay(150);
  cursorPosition = () => center(ball);
  await delay(450);
  if (!panel.isVisible()) errors.push('从面板返回悬浮球时误收起');
  cursorPosition = () => outside;
  await delay(450);
  if (panel.isVisible() || hoverWatch) errors.push('离开悬浮球和面板后未自动收起');
  showPanel(false);
  await delay(450);
  if (!panel.isVisible()) errors.push('单击展开的面板被自动收起');
  panel.hide();
  const area = screen.getDisplayMatching(ball.getBounds()).workArea;
  const originalMode = compact;
  for (const side of ['right', 'left']) {
    const right = side === 'right';
    const edge = right ? area.x + area.width : area.x;
    cursorPosition = () => ({ x: right ? edge - 12 : edge + 12, y: area.y + 65 });
    moveBall(right ? edge - ballSize - 5 : edge + 5, area.y + 40);
    settleBall();
    await delay(200);
    if (!compact || !panel.isVisible() || !hoverWatch) errors.push('贴边未自动展开简约卡片 ' + side);
    cursorPosition = () => outside;
    await delay(650);
    const shift = () => ball.webContents.executeJavaScript(
      "new DOMMatrix(getComputedStyle(document.getElementById('ball')).transform).m41");
    if (dock !== side || !tucked || Math.abs(await shift() - (right ? 1 : -1) * (ballSize - PEEK)) > 1)
      errors.push('dock collapse ' + side);
    if (panel.isVisible() || hoverWatch) errors.push('首次贴边后移开鼠标未收起简约卡片 ' + side);
    await shoot('tucked-' + side, ball);
    cursorPosition = () => ({x: right ? edge - 2 : edge + 2, y: area.y + 65});
    await delay(300);
    if (tucked || Math.abs(await shift()) > 1) errors.push('dock reveal ' + side);
    await shoot('revealed-' + side, ball);
    await pointer('mouseenter');
    await delay(1200);
    await pointer('mouseleave');
    const card = panel.getBounds();
    if (Math.abs(card.x + (right ? card.width : 0) - edge) > 2 || card.y < ball.getBounds().y + ballSize)
      errors.push('dock card ' + side);
    cursorPosition = () => center(panel);
    await delay(700);
    if (!panel.isVisible() || !tucked || panel.getBounds().x !== card.x)
      errors.push('球体收起时卡片未保持贴边 ' + side);
    cursorPosition = () => outside;
    await delay(500);
    if (panel.isVisible() || !tucked || hoverWatch) errors.push('离开贴边卡片后未自动收起 ' + side);
    moveBall(ball.getBounds().x, area.y + area.height - ballSize - 10);
    placePanel();
    const above = panel.getBounds();
    if (above.y + above.height > ball.getBounds().y) errors.push('屏幕底部卡片遮挡悬浮球 ' + side);
    cursorPosition = () => ({x: right ? edge - 2 : edge + 2, y: ball.getBounds().y + ballSize / 2});
    await delay(300);
    await pointer('mouseenter');
    await delay(1200);
    if (!compact || !panel.isVisible() || !hoverWatch) errors.push('贴边悬停未打开简约卡片 ' + side);
    await pointer('mouseleave');
    cursorPosition = () => outside;
    await delay(150);
    if (!panel.isVisible()) errors.push('贴边悬停卡片过早收起 ' + side);
    cursorPosition = () => center(panel);
    await delay(500);
    if (!panel.isVisible()) errors.push('移入贴边简约卡片时误收起 ' + side);
    cursorPosition = () => outside;
    await delay(450);
    if (panel.isVisible() || hoverWatch) errors.push('贴边悬停卡片未自动收起 ' + side);
    undockBall();
    moveBall(area.x + 100, area.y + 100);
    settleBall();
    await delay(200);
    if (dock || tucked || panel.isVisible() || compact !== originalMode)
      errors.push('拖离边缘后未恢复普通模式 ' + side);
  }
  const result = {
    ok: errors.length === 0,
    errors,
    theme,
    ballSize,
    panelTransparency,
    native: nativeGlass,
    addr: state.addr,
    quotas: state.quotas.length,
    groups: state.groups.length,
    usage: { today: !!state.usage.today, d7: !!state.usage.d7, d30: !!state.usage.d30 },
    stateErrors: state.errors,
    metrics,
    click,
    shots,
  };
  process.stdout.write('SELFTEST ' + JSON.stringify(result) + '\n');
  app.exit(result.ok ? 0 : 1);
}

async function start() {
  syncGlassAppearance();
  startFullscreenMonitor();
  if (owner && !SELFTEST) ballSize = require('./lib/settings').readSettings(config, owner)?.size ?? ballSize;
  createBall(SELFTEST);
  createPanel(SELFTEST && !nativePanelTest);
  registerIpc();
  if (SELFTEST) {
    await runSelftest();
    return;
  }
  if (owner) {
    app.on('render-process-gone', (_, contents) => {
      if (!app.isQuitting && (contents === ball?.webContents || contents === panel?.webContents)) {
        app.exit(1);
      }
    });
    if (!applyPluginSettings()) return;
    setInterval(applyPluginSettings, 1200);
  }
  const restoreDock = () => {
    if (!ball || ball.isDestroyed() || drag) return;
    settleBall(dock, { preserveTuck: true });
  };
  screen.on('display-removed', restoreDock);
  screen.on('display-metrics-changed', restoreDock);
  await refreshQuotas();
  broadcast();
  scheduleRotation();
  scheduleTick();
}

if (!SELFTEST && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  if (!SELFTEST) holdInstancePipe();
  app.on('second-instance', (_, args) => {
    if (args.some((a) => a.startsWith('--magpie-owner='))) return;
    if (fullscreenActive) return;
    if (panel && !panel.isDestroyed()) {
      placePanel();
      showBackdrop();
      panel.show();
    }
  });
  app.on('before-quit', () => {
    app.isQuitting = true;
    fullscreenMonitor?.stop();
  });
  app.on('will-quit', () => {
    fullscreenMonitor?.stop();
    if (instanceServer) {
      try { instanceServer.close(); } catch {}
      instanceServer = null;
    }
  });
  process.on('exit', () => fullscreenMonitor?.stop());
  app.on('window-all-closed', () => app.quit());
  app.whenReady().then(start);
}

