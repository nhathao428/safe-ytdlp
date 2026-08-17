'use strict';

const { QueueLimitError } = require('./errors');

/**
 * A counting semaphore with strict FIFO ordering and an optional bounded
 * queue.
 *
 * Spawning one process per inbound request is the easiest way to take a box
 * down: each `yt-dlp` invocation costs a process, a few file descriptors and
 * real memory. This class caps how many run at once and, just as importantly,
 * caps how many are allowed to *wait*. An unbounded wait queue only converts a
 * CPU exhaustion problem into a memory exhaustion problem.
 *
 * Waiters are released in the order they arrived, so a burst of traffic cannot
 * starve the requests that queued first.
 */
class Semaphore {
  /**
   * @param {number} limit maximum number of concurrent holders, >= 1
   * @param {object} [options]
   * @param {number} [options.maxQueue=Infinity] maximum number of queued waiters
   */
  constructor(limit, options = {}) {
    const { maxQueue = Infinity } = options;

    if (!Number.isInteger(limit) || limit < 1) {
      throw new TypeError('Semaphore limit must be a positive integer');
    }
    if (maxQueue !== Infinity && (!Number.isInteger(maxQueue) || maxQueue < 0)) {
      throw new TypeError('Semaphore maxQueue must be a non-negative integer or Infinity');
    }

    this.limit = limit;
    this.maxQueue = maxQueue;
    this._active = 0;
    this._queue = [];
  }

  /** @returns {number} how many holders are currently running */
  get active() {
    return this._active;
  }

  /** @returns {number} how many callers are waiting for a slot */
  get queued() {
    return this._queue.length;
  }

  /**
   * Acquire a slot.
   *
   * Resolves immediately when the semaphore is below its limit, otherwise
   * queues in FIFO order. Rejects with {@link QueueLimitError} when the queue
   * is already at `maxQueue`.
   *
   * @returns {Promise<() => void>} a release function, safe to call more than once
   */
  acquire() {
    if (this._active < this.limit) {
      this._active += 1;
      return Promise.resolve(this._makeRelease());
    }
    if (this._queue.length >= this.maxQueue) {
      return Promise.reject(
        new QueueLimitError(
          'Concurrency queue is full (' + this.maxQueue + ' waiting)',
          this.maxQueue
        )
      );
    }
    return new Promise((resolve, reject) => {
      this._queue.push({ resolve, reject });
    });
  }

  /**
   * Run `fn` while holding a slot, releasing it however `fn` settles.
   *
   * @template T
   * @param {() => Promise<T>|T} fn
   * @returns {Promise<T>}
   */
  async run(fn) {
    const release = await this.acquire();
    try {
      return await fn();
    } finally {
      release();
    }
  }

  /**
   * Reject every queued waiter without disturbing the holders that are already
   * running. Useful during shutdown.
   *
   * @param {Error} [reason]
   * @returns {number} how many waiters were rejected
   */
  drainQueue(reason) {
    const err =
      reason || new QueueLimitError('Concurrency queue was drained', this.maxQueue);
    const waiting = this._queue.splice(0, this._queue.length);
    for (const waiter of waiting) waiter.reject(err);
    return waiting.length;
  }

  /**
   * Build a release function that is idempotent, so a caller releasing twice
   * cannot hand out a slot that was never held.
   *
   * @returns {() => void}
   * @private
   */
  _makeRelease() {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this._release();
    };
  }

  /** @private */
  _release() {
    const next = this._queue.shift();
    if (next) {
      // Hand the slot straight to the next waiter: `_active` stays unchanged.
      next.resolve(this._makeRelease());
      return;
    }
    this._active -= 1;
  }
}

module.exports = { Semaphore };
