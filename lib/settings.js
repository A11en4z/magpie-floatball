'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');

function readGateway(config) {
  try {
    const owner = JSON.parse(fs.readFileSync(path.join(config, 'gateway.json'), 'utf8')).pid;
    if (!Number.isSafeInteger(owner) || owner <= 0) return null;
    process.kill(owner, 0);
    return owner;
  } catch {
    return null;
  }
}

function readPlugin(config) {
  try {
    const root = path.resolve(__dirname, '..').toLowerCase();
    const plugin = path.join(root, 'plugin');
    const entry = JSON.parse(fs.readFileSync(path.join(config, 'plugins.json'), 'utf8')).plugins.find(p =>
      typeof p.spec === 'string' && (
        [root, plugin].includes(path.resolve(p.spec).toLowerCase()) ||
        /^github:A11en4z\/magpie-floatball(?:#.*)?$/i.test(p.spec)
      ));
    if (!entry || entry.off) return false;
    const { opacity, seconds, size, panelTransparency } = entry.options || {};
    return {
      panelTransparency: Number.isInteger(panelTransparency) && panelTransparency >= 0 && panelTransparency <= 95
        ? panelTransparency : 85,
      size: [48, 56, 64, 80].includes(size) ? size : 64,
      opacity: Number.isInteger(opacity) && opacity >= 40 && opacity <= 100 ? opacity / 100 : 1,
      pollMs: [30, 60, 120, 300].includes(seconds) ? seconds * 1000 : 60000
    };
  } catch {
    return null;
  }
}

function readSettings(config, owner) {
  return owner && readGateway(config) === owner ? readPlugin(config) : null;
}

function pipeId(config) {
  return createHash('sha256').update(path.resolve(config).toLowerCase()).digest('hex').slice(0, 20);
}

function supervisorPipe(config) {
  return '\\\\.\\pipe\\magpie-floatball-' + pipeId(config);
}

function instancePipe(config) {
  return '\\\\.\\pipe\\magpie-floatball-instance-' + pipeId(config);
}

function stateDirectory(dir) {
  return dir || path.join(process.env.APPDATA || os.homedir(), 'magpie-floatball');
}

function manualExitFile(dir) {
  return path.join(stateDirectory(dir), 'manual-exit.json');
}

function readManualExit(dir) {
  try {
    const data = JSON.parse(fs.readFileSync(manualExitFile(dir), 'utf8'));
    return Number.isSafeInteger(data.owner) && data.owner > 0 ? data.owner : null;
  } catch {
    return null;
  }
}

function writeManualExit(owner, dir) {
  if (!Number.isSafeInteger(owner) || owner <= 0) return false;
  try {
    const file = manualExitFile(dir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = file + '.' + process.pid + '.tmp';
    fs.writeFileSync(temp, JSON.stringify({ owner }));
    fs.renameSync(temp, file);
    return true;
  } catch {
    return false;
  }
}

function clearManualExit(dir) {
  try {
    fs.unlinkSync(manualExitFile(dir));
  } catch {}
}

function reconcileManualExit(gateway, plugin, dir) {
  const owner = readManualExit(dir);
  if (owner === null) return null;
  if (plugin === false || (gateway && owner !== gateway)) {
    clearManualExit(dir);
    return null;
  }
  return owner === gateway ? owner : null;
}

module.exports = {
  readSettings, readGateway, readPlugin, MANUAL_EXIT: 42,
  pipeId, supervisorPipe, instancePipe,
  stateDirectory, manualExitFile, readManualExit, writeManualExit, clearManualExit, reconcileManualExit
};
