'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { Semaphore } = require('../src/semaphore');
const { QueueLimitError } = require('../src/errors');

/** @param {number} ms */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('rejects a non-positive limit', () => {
  assert.throws(() => new Semaphore(0), TypeError);
  assert.throws(() => new Semaphore(-1), TypeError);
  assert.throws(() => new Semaphore(1.5), TypeError);
});

test('rejects an invalid maxQueue', () => {
  assert.throws(() => new Semaphore(1, { maxQueue: -1 }), TypeError);
});

test('starts idle', () => {
  const sem = new Semaphore(2);
  assert.equal(sem.active, 0);
  assert.equal(sem.queued, 0);
  assert.equal(sem.limit, 2);
});

test('grants slots up to the limit without queueing', async () => {
  const sem = new Semaphore(2);
  const a = await sem.acquire();
  const b = await sem.acquire();
  assert.equal(sem.active, 2);
  assert.equal(sem.queued, 0);
  a();
  b();
});

test('queues once the limit is reached', async () => {
  const sem = new Semaphore(1);
  const release = await sem.acquire();
  const pending = sem.acquire();
  assert.equal(sem.queued, 1);
  release();
  (await pending)();
  assert.equal(sem.active, 0);
});

test('never exceeds the concurrency limit under load', async () => {
  const sem = new Semaphore(3);
  let running = 0;
  let peak = 0;

  await Promise.all(
    Array.from({ length: 30 }, () =>
      sem.run(async () => {
        running += 1;
        peak = Math.max(peak, running);
        await sleep(5);
        running -= 1;
      })
    )
  );

  assert.equal(peak, 3);
  assert.equal(sem.active, 0);
  assert.equal(sem.queued, 0);
});

test('releases waiters in FIFO order', async () => {
  const sem = new Semaphore(1);
  const order = [];
  const first = await sem.acquire();

  const waiters = [1, 2, 3, 4, 5].map((n) =>
    sem.acquire().then((release) => {
      order.push(n);
      release();
    })
  );

  first();
  await Promise.all(waiters);
  assert.deepEqual(order, [1, 2, 3, 4, 5]);
});

test('rejects new waiters when the queue is full', async () => {
  const sem = new Semaphore(1, { maxQueue: 2 });
  const release = await sem.acquire();
  const queued = [sem.acquire(), sem.acquire()];

  await assert.rejects(() => sem.acquire(), QueueLimitError);
  assert.equal(sem.queued, 2);

  release();
  for (const p of queued) (await p)();
});

test('queue limit error exposes the configured maximum', async () => {
  const sem = new Semaphore(1, { maxQueue: 0 });
  const release = await sem.acquire();
  try {
    await sem.acquire();
    assert.fail('should have thrown');
  } catch (err) {
    assert.equal(err.code, 'E_QUEUE_FULL');
    assert.equal(err.maxQueue, 0);
  }
  release();
});

test('run releases the slot when the callback throws', async () => {
  const sem = new Semaphore(1);
  await assert.rejects(
    () =>
      sem.run(() => {
        throw new Error('boom');
      }),
    /boom/
  );
  assert.equal(sem.active, 0);
  assert.equal(sem.queued, 0);
});

test('run returns the callback result', async () => {
  const sem = new Semaphore(1);
  assert.equal(await sem.run(async () => 'done'), 'done');
});

test('releasing twice does not hand out a phantom slot', async () => {
  const sem = new Semaphore(1);
  const release = await sem.acquire();
  release();
  release();
  assert.equal(sem.active, 0);
});

test('drainQueue rejects waiters but leaves holders alone', async () => {
  const sem = new Semaphore(1);
  const release = await sem.acquire();
  const waiting = sem.acquire();
  const rejected = assert.rejects(() => waiting, QueueLimitError);

  assert.equal(sem.drainQueue(), 1);
  await rejected;
  assert.equal(sem.active, 1);

  release();
  assert.equal(sem.active, 0);
});
