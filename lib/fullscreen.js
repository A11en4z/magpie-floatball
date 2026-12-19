'use strict';
const { spawn } = require('node:child_process');
const path = require('node:path');

function supported() {
  return process.platform === 'win32' && !process.argv.includes('--selftest');
}

function createFullscreenMonitor(options = {}) {
  const parentPid = options.parentPid || process.pid;
  const excludePids = [process.pid, ...(options.excludePids || [])].filter((v, i, a) => a.indexOf(v) === i);
  const excludeExes = [process.execPath, ...(options.excludeExes || [])].filter((v, i, a) => v && a.indexOf(v) === i);
  const onChange = typeof options.onChange === 'function' ? options.onChange : () => {};
  const monitor = { state: false, enabled: supported(), stopped: false, process: null };

  monitor.stop = () => {
    if (monitor.stopped) return;
    monitor.stopped = true;
    const child = monitor.process;
    monitor.process = null;
    if (child && child.exitCode === null) {
      try { child.kill(); } catch {}
    }
  };

  if (!monitor.enabled) return monitor;

  const systemRoot = process.env.SystemRoot || 'C:\\Windows';
  const powershell = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = path.join(__dirname, 'fullscreen-helper.ps1');
  const args = [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden',
    '-File', script, '-ParentPid', String(parentPid),
    '-ExcludeExes', excludeExes.join('|')
  ];

  try {
    const child = spawn(powershell, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    monitor.process = child;
    let buffer = '';
    const update = (value) => {
      if (monitor.state === value) return;
      monitor.state = value;
      try { onChange(value); } catch {}
    };
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (line === '1' || line === '0') update(line === '1');
      }
    });
    child.on('error', () => {});
    child.on('exit', () => { if (monitor.process === child) monitor.process = null; });
    if (typeof child.unref === 'function') child.unref();
  } catch {
    monitor.process = null;
  }
  return monitor;
}

module.exports = { createFullscreenMonitor, supported };
