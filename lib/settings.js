'use strict';
const fs = require('node:fs');
const path = require('node:path');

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

module.exports = { readSettings, readGateway, readPlugin, MANUAL_EXIT: 42 };
