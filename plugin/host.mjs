import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import settings from '../lib/settings.js';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const config = path.join(os.homedir(), '.config', 'magpie');
const {readGateway, readPlugin, supervisorPipe, readManualExit, clearManualExit} = settings;

function findNode() {
  const dirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const candidate = path.join(dir.replace(/^"|"$/g, ''), process.platform === 'win32' ? 'node.exe' : 'node');
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {}
  }
  return 'node';
}

function powershellPath() {
  return path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

function psQuote(value) {
  return "'" + String(value).replaceAll("'", "''") + "'";
}

function launchViaWmi(owner) {
  return new Promise(resolve => {
    const commandLine = '"' + findNode() + '" "' + path.join(root, 'plugin', 'launch.cjs') + '" ' + owner;
    const script = [
      "$ErrorActionPreference='Stop'",
      'try {',
      '$si = New-CimInstance -ClassName Win32_ProcessStartup -Property @{ShowWindow=[uint16]0} -ClientOnly',
      '$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{CommandLine=' + psQuote(commandLine) + '; CurrentDirectory=' + psQuote(root) + '; ProcessStartupInformation=$si}',
      'if ($r.ReturnValue -eq 0) { exit 0 } else { exit 1 }',
      '} catch { exit 1 }'
    ].join('; ');
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    let settled = false;
    const finish = ok => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ok);
    };
    const child = spawn(powershellPath(), [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded
    ], {windowsHide: true, stdio: 'ignore'});
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      finish(false);
    }, 8000);
    child.once('error', () => finish(false));
    child.once('exit', code => finish(code === 0));
  });
}

function launchFallback(owner) {
  const child = spawn(findNode(), [path.join(root, 'plugin', 'launch.cjs'), String(owner)], {
    cwd: root, stdio: 'ignore', windowsHide: true, detached: true
  });
  child.on('error', e => console.error('悬浮球启动失败', e.message));
  child.unref();
}

export default {
  id: 'magpie-floatball',
  async server() {
    if (process.platform !== 'win32') return {};
    let attempt = null;
    // Only the gateway's long-lived host owns a desktop window. CLI probes also load plugins.
    function launch() {
      if (attempt) return true;
      const owner = readGateway(config);
      if (!owner) return false;
      const plugin = readPlugin(config);
      if (plugin === false) {
        clearManualExit();
        return true;
      }
      if (!plugin) return false;
      const suppressed = readManualExit();
      if (suppressed !== null) {
        if (suppressed === owner) return true;
        clearManualExit();
      }
      if (fs.existsSync(supervisorPipe(config))) return true;
      attempt = launchViaWmi(owner)
        .then(ok => { if (!ok) launchFallback(owner); })
        .catch(() => launchFallback(owner))
        .finally(() => { attempt = null; });
      return true;
    }
    if (!launch()) {
      let retries = 20;
      const timer = setInterval(() => {
        if (launch() || !--retries) clearInterval(timer);
      }, 500);
      timer.unref();
    }
    return {};
  }
};
