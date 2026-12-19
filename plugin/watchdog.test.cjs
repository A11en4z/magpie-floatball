'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { supervise } = require('./launch.cjs');
const { MANUAL_EXIT, readManualExit, writeManualExit, clearManualExit } = require('../lib/settings');

function fixture({ auto = true, ...options } = {}) {
  let time = 0;
  const launches = [], stops = [];
  const check = supervise({
    now: () => time,
    start(owner) {
      const child = new EventEmitter();
      launches.push({ owner, child });
      return child;
    },
    stop: reason => stops.push(reason),
    report() {},
    ...options
  });
  function tick(ms, owner = 1, enabled = true) {
    time += ms;
    check(owner, enabled);
  }
  if (auto) tick(0);
  return { launches, stops, tick };
}

test('crashes back off and a stable run resets the delay', () => {
  const { launches, tick } = fixture();
  launches[0].child.emit('exit', 1);
  tick(999);
  assert.equal(launches.length, 1);
  tick(1);
  launches[1].child.emit('error', new Error());
  tick(1999);
  assert.equal(launches.length, 2);
  tick(1);
  tick(30000);
  launches[2].child.emit('exit', 0);
  tick(1000);
  assert.equal(launches.length, 4);
});

test('gateway update waits for the previous window and starts only one replacement', () => {
  const { launches, tick } = fixture();
  tick(1000, null);
  tick(80000, 2);
  assert.equal(launches.length, 1);
  launches[0].child.emit('exit', 0);
  tick(1000, 2);
  tick(1000, 2);
  assert.deepEqual(launches.map(x => x.owner), [1, 2]);
});

test('brief config failure is tolerated, prolonged downtime stops the supervisor', () => {
  const { launches, stops, tick } = fixture();
  tick(1000, 1, null);
  tick(1000);
  assert.equal(launches.length, 1);
  tick(1000, null);
  launches[0].child.emit('exit', 0);
  tick(119999, null);
  assert.equal(stops.length, 0);
  tick(1, null);
  assert.equal(stops.length, 1);
});

test('manual exit suppresses recovery while disabled plugin stops the supervisor', () => {
  const manual = fixture();
  manual.launches[0].child.emit('exit', MANUAL_EXIT);
  manual.tick(60000);
  assert.equal(manual.launches.length, 1);
  assert.equal(manual.stops.length, 0);

  const disabled = fixture();
  disabled.tick(1000, 1, false);
  disabled.launches[0].child.emit('exit', 0);
  disabled.tick(60000);
  assert.equal(disabled.launches.length, 1);
  assert.equal(disabled.stops.length, 1);
});

test('manual exit persists across supervisors until gateway changes or plugin disables', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'floatball-manual-'));
  const store = {
    readSuppression: () => readManualExit(dir),
    writeSuppression: owner => writeManualExit(owner, dir),
    clearSuppression: () => clearManualExit(dir)
  };
  try {
    const first = fixture(store);
    first.launches[0].child.emit('exit', MANUAL_EXIT);
    assert.equal(readManualExit(dir), 1);

    const sameGateway = fixture({ ...store, auto: false });
    sameGateway.tick(0);
    sameGateway.tick(60000);
    assert.equal(sameGateway.launches.length, 0);
    assert.equal(sameGateway.stops.length, 0);
    assert.equal(readManualExit(dir), 1);

    const newGateway = fixture({ ...store, auto: false });
    newGateway.tick(0, 2);
    assert.equal(readManualExit(dir), null);
    assert.equal(newGateway.launches.length, 1);
    assert.equal(newGateway.launches[0].owner, 2);

    writeManualExit(2, dir);
    const disabled = fixture({ ...store, auto: false });
    disabled.tick(0, 2, false);
    assert.equal(readManualExit(dir), null);
    assert.equal(disabled.launches.length, 0);
    assert.equal(disabled.stops.at(-1), 'plugin disabled');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('fullscreen defers restart without backoff and resumes immediately', () => {
  let fullscreen = true;
  const deferred = fixture({ auto: false, isFullscreen: () => fullscreen });
  deferred.tick(0);
  assert.equal(deferred.launches.length, 0);
  fullscreen = false;
  deferred.tick(1000);
  assert.equal(deferred.launches.length, 1);

  fullscreen = true;
  deferred.launches[0].child.emit('exit', 1);
  deferred.tick(60000);
  assert.equal(deferred.launches.length, 1);
  fullscreen = false;
  deferred.tick(0);
  assert.equal(deferred.launches.length, 2);
});

test('existing single-instance lock prevents repeated launches', () => {
  let running = true;
  const f = fixture({ auto: false, instanceRunning: () => running });
  f.tick(0);
  assert.equal(f.launches.length, 0);
  running = false;
  f.tick(1000);
  assert.equal(f.launches.length, 1);
  running = true;
  f.launches[0].child.emit('exit', 0);
  for (let i = 0; i < 10; i++) f.tick(5000);
  assert.equal(f.launches.length, 1);
  running = false;
  f.tick(5000);
  assert.equal(f.launches.length, 2);
});
