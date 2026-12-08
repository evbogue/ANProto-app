import { test } from 'node:test';
import assert from 'node:assert/strict';
import { queueSend, registerNetworkSenders, subscribeHashRequest, completeHashRequest, clearQueue, getQueueSize, pauseQueue, resumeQueue } from '../network_queue.js';

test('image requests report queued, sent, timed out, retry and received states', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const hash = 'a'.repeat(43) + '=';
  const states = [];
  const stop = subscribeHashRequest(hash, ({ state }) => states.push(state));
  registerNetworkSenders({ hasWs: () => false, hasGossip: () => false });
  queueSend(hash);
  assert.equal(states.at(-1), 'queued');
  t.mock.timers.tick(1000);
  assert.equal(states.at(-1), 'queued');
  const sent = [];
  registerNetworkSenders({ hasWs: () => true, sendWs: msg => sent.push(msg) });
  t.mock.timers.tick(100);
  assert.deepEqual(sent, [hash]);
  assert.equal(states.at(-1), 'requested');
  t.mock.timers.tick(15000);
  assert.equal(states.at(-1), 'idle');
  assert.equal(getQueueSize(), 0);
  assert.equal(queueSend(hash, { retry: true }), true);
  assert.equal(states.at(-1), 'queued');
  completeHashRequest(hash);
  assert.equal(states.at(-1), 'received');
  assert.equal(getQueueSize(), 0);
  stop(); clearQueue();
});

test('queued image requests time out to idle when no transport becomes ready', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const hash = 'b'.repeat(43) + '=';
  const states = [];
  const stop = subscribeHashRequest(hash, ({ state }) => states.push(state));
  registerNetworkSenders({ hasWs: () => false, hasGossip: () => false });
  queueSend(hash);
  assert.equal(states.at(-1), 'queued');
  assert.equal(getQueueSize(), 1);
  t.mock.timers.tick(45000);
  assert.equal(states.at(-1), 'idle');
  assert.equal(getQueueSize(), 0);
  stop(); clearQueue();
});

test('pausing publishes paused and resuming restores the queued request', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const hash = 'c'.repeat(43) + '=';
  const states = [];
  const stop = subscribeHashRequest(hash, ({ state }) => states.push(state));
  registerNetworkSenders({ hasWs: () => false, hasGossip: () => false });
  queueSend(hash);
  assert.equal(states.at(-1), 'queued');
  pauseQueue();
  assert.equal(states.at(-1), 'paused');
  t.mock.timers.tick(60000);
  assert.equal(states.at(-1), 'paused', 'paused requests must not time out');
  resumeQueue();
  assert.equal(states.at(-1), 'queued');
  assert.equal(getQueueSize(), 1);
  stop(); clearQueue();
});

test('record requests share a queue and prefer the transport that completes them', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100_000 });
  t.after(() => clearQueue());
  const deliveries = [];
  const first = 'd'.repeat(43) + '=';
  const second = 'e'.repeat(43) + '=';
  let httpSignal;
  registerNetworkSenders({
    hasWs: () => true,
    sendWs: hash => deliveries.push(['ws', hash]),
    hasGossip: () => true,
    sendGossip: hash => deliveries.push(['gossip', hash]),
  });
  const requestHttp = (hash, signal) => {
    deliveries.push(['http', hash]);
    httpSignal = signal;
    return new Promise(() => {});
  };

  queueSend(first, { requestHttp });
  queueSend(first, { priority: 'high', requestHttp });
  assert.equal(getQueueSize(), 1);
  t.mock.timers.tick(1);
  await Promise.resolve();
  assert.deepEqual(deliveries, [['http', first]]);
  resumeQueue();
  assert.equal(httpSignal.aborted, false, 'adding a transport keeps the active attempt');
  t.mock.timers.tick(850);
  assert.deepEqual(deliveries, [['http', first], ['ws', first]]);
  completeHashRequest(first, 'ws');
  assert.equal(httpSignal.aborted, true);
  assert.equal(getQueueSize(), 0);

  queueSend(second, { requestHttp });
  t.mock.timers.tick(101);
  assert.deepEqual(deliveries.at(-1), ['ws', second], 'the verified WebSocket result earns priority');
  t.mock.timers.tick(850);
  assert.deepEqual(deliveries.at(-1), ['gossip', second], 'the healthy alternative is tried when WebSocket stalls');
  completeHashRequest(second, 'gossip');
  t.mock.timers.tick(1000);
  await Promise.resolve();
  assert.equal(getQueueSize(), 0);
  assert.equal(deliveries.length, 4);
});

test('local record lookup finishes before remote transports are attempted', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100_000 });
  t.after(() => clearQueue());
  const deliveries = [];
  const hit = 'f'.repeat(43) + '=';
  const miss = 'g'.repeat(43) + '=';
  let finishLocal;
  registerNetworkSenders({
    hasWs: () => true,
    sendWs: hash => deliveries.push(['ws', hash]),
    hasGossip: () => true,
    sendGossip: hash => deliveries.push(['gossip', hash]),
  });
  const requestLocal = hash => {
    deliveries.push(['local', hash]);
    return new Promise(resolve => { finishLocal = resolve; });
  };
  const requestHttp = hash => deliveries.push(['http', hash]);
  queueSend(hit, { requestLocal, requestHttp });
  t.mock.timers.tick(1200);
  await Promise.resolve();
  assert.deepEqual(deliveries, [['local', hit]]);
  completeHashRequest(hit, 'local');
  finishLocal(true);
  t.mock.timers.tick(1000);
  assert.equal(getQueueSize(), 0);

  queueSend(miss, { requestLocal, requestHttp });
  t.mock.timers.tick(1);
  await Promise.resolve();
  assert.deepEqual(deliveries.at(-1), ['local', miss]);
  finishLocal(false);
  await new Promise(setImmediate);
  t.mock.timers.tick(100);
  await Promise.resolve();
  assert.deepEqual(deliveries.at(-1), ['http', miss]);
});
