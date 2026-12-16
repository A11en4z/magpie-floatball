'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { supervise } = require('./launch.cjs');
const { MANUAL_EXIT } = require('../lib/settings');

function fixture() {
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
    report() {}
  });
  function tick(ms, owner = 1, enabled = true) {
    time += ms;
    check(owner, enabled);
  }
  tick(0);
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

test('manual exit and disabled plugin both suppress recovery', () => {
  for (const manual of [true, false]) {
    const { launches, stops, tick } = fixture();
    if (!manual) tick(1000, 1, false);
    launches[0].child.emit('exit', manual ? MANUAL_EXIT : 0);
    tick(60000);
    assert.equal(launches.length, 1);
    assert.equal(stops.length, 1);
  }
});
