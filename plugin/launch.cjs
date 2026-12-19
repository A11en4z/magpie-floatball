'use strict';
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const os = require('node:os');
const {
  readGateway, readPlugin, MANUAL_EXIT,
  supervisorPipe, instancePipe,
  readManualExit, writeManualExit, clearManualExit
} = require('../lib/settings');
const { createFullscreenMonitor } = require('../lib/fullscreen');
const config = path.join(os.homedir(), '.config', 'magpie');
const root = path.resolve(__dirname, '..');
const logFile = path.join(process.env.APPDATA || os.homedir(), 'magpie-floatball', 'watchdog.log');

function log(message) {
  try {
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    if (fs.statSync(logFile, { throwIfNoEntry: false })?.size > 256 * 1024) {
      fs.renameSync(logFile, logFile + '.1');
    }
    fs.appendFileSync(logFile, new Date().toISOString() + ' ' + message + '\n');
  } catch {} // Diagnostics must not prevent recovery.
}

function launch(owner) {
  const exe = require('electron');
  if (readGateway(config) !== owner || !readPlugin(config)) return;
  return spawn(exe, [root, '--magpie-owner=' + owner], {
    cwd: root, stdio: 'ignore', detached: true, windowsHide: true
  });
}

function supervise({
  start, stop, report, now = Date.now,
  isFullscreen = () => false,
  instanceRunning = () => false,
  readSuppression = () => null,
  writeSuppression = () => {},
  clearSuppression = () => {}
}) {
  let child, owner, missingSince, stopped = false;
  let nextAttempt = 0, delay = 1000;
  let deferred = false, waitingInstance = false;
  let localSuppression = null;
  return function check(gateway, plugin) {
    if (stopped) return;
    const time = now();
    if (!gateway || !plugin) {
      if (plugin === false && (readSuppression() !== null || localSuppression !== null)) {
        clearSuppression();
        localSuppression = null;
      }
      missingSince ??= time;
      if (plugin === false || time - missingSince >= 120000) {
        stopped = true;
        stop(plugin === false ? 'plugin disabled' : 'gateway or config unavailable');
      }
      return;
    }
    missingSince = undefined;
    if (owner !== gateway) {
      owner = gateway;
      nextAttempt = 0;
      delay = 1000;
      deferred = false;
      waitingInstance = false;
      report('gateway ' + owner);
    }
    const persisted = readSuppression();
    if (persisted !== null && persisted !== undefined && persisted !== owner) {
      clearSuppression();
      localSuppression = null;
    }
    const suppressed = persisted !== null && persisted !== undefined ? persisted : localSuppression;
    if (suppressed !== null && suppressed !== undefined) {
      if (suppressed !== owner) {
        clearSuppression();
        localSuppression = null;
      } else {
        return;
      }
    }
    if (isFullscreen()) {
      if (!child) deferred = true;
      return;
    }
    if (deferred) {
      deferred = false;
      nextAttempt = 0;
    }
    if (child) return;
    if (instanceRunning()) {
      if (!waitingInstance) report('instance running');
      waitingInstance = true;
      return;
    }
    waitingInstance = false;
    if (time < nextAttempt) return;
    const startedFor = owner;
    let settled = false;
    function ended(code, reason) {
      if (settled) return;
      settled = true;
      child = null;
      report('exit ' + (reason || code));
      if (startedFor !== owner || stopped) return;
      if (code === MANUAL_EXIT) {
        localSuppression = startedFor;
        writeSuppression(startedFor);
        report('manual exit');
        return;
      }
      if (isFullscreen()) {
        deferred = true;
        nextAttempt = 0;
        return;
      }
      if (now() - time >= 30000) delay = 1000;
      nextAttempt = now() + delay;
      delay = Math.min(delay * 2, 30000);
    }
    try {
      child = start(owner);
      if (!child) return;
      report('started ' + child.pid);
      child.once('error', err => ended(null, err.code || 'spawn error'));
      child.once('exit', ended);
    } catch (err) {
      ended(null, err.code || 'launch error');
    }
  };
}

if (require.main === module) {
  // Windows releases the pipe automatically if the supervisor dies.
  const lock = net.createServer(socket => socket.destroy());
  lock.on('error', err => {
    log('lock ' + err.code);
    if (err.code === 'EADDRINUSE') process.exitCode = 0;
  });
  lock.listen(supervisorPipe(config), () => {
    const electronExe = require('electron');
    let timer, check;
    const monitor = createFullscreenMonitor({
      parentPid: process.pid,
      excludeExes: [electronExe],
      onChange: () => { if (check) tick(); }
    });
    const tick = () => check(readGateway(config), readPlugin(config));
    check = supervise({
      start: launch, report: log,
      isFullscreen: () => monitor.state,
      instanceRunning: () => fs.existsSync(instancePipe(config)),
      readSuppression: () => readManualExit(),
      writeSuppression: owner => writeManualExit(owner),
      clearSuppression: () => clearManualExit(),
      stop(reason) {
        log(reason);
        clearInterval(timer);
        lock.close();
        monitor.stop();
      }
    });
    timer = setInterval(tick, 1000);
    tick();
    process.on('exit', () => monitor.stop());
  });
}

module.exports = { supervise };
