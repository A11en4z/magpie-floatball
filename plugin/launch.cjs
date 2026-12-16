'use strict';
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { readGateway, readPlugin, MANUAL_EXIT } = require('../lib/settings');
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
    cwd: root, stdio: 'ignore', detached: true
  });
}

function supervise({ start, stop, report, now = Date.now }) {
  let child, owner, missingSince, stopped = false;
  let nextAttempt = 0, delay = 1000;
  return function check(gateway, plugin) {
    if (stopped) return;
    const time = now();
    if (!gateway || !plugin) {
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
      report('gateway ' + owner);
    }
    // The previous window releases Electron's single-instance lock on owner change.
    if (child || time < nextAttempt) return;
    const startedFor = owner;
    function ended(code, reason) {
      child = null;
      report('exit ' + (reason || code));
      if (startedFor !== owner || stopped) return;
      if (code === MANUAL_EXIT) {
        stopped = true;
        stop('manual exit');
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
  const id = createHash('sha256').update(config.toLowerCase()).digest('hex').slice(0, 20);
  const lock = net.createServer(socket => socket.destroy());
  lock.on('error', err => {
    if (err.code !== 'EADDRINUSE') log('lock ' + err.code);
  });
  lock.listen('\\\\.\\pipe\\magpie-floatball-' + id, () => {
    const check = supervise({
      start: launch, report: log,
      stop(reason) {
        log(reason);
        clearInterval(timer);
        lock.close();
      }
    });
    const tick = () => check(readGateway(config), readPlugin(config));
    const timer = setInterval(tick, 1000);
    tick();
  });
}

module.exports = { supervise };
