import test from 'node:test';
import assert from 'node:assert/strict';
import { createBetaAccess } from './beta-access.js';

const verified = { uid: 'a', emailVerified: true };
const enabled = { cadParametric: true };

function setup(user = verified) {
  const streams = [], changes = [];
  const access = createBetaAccess({
    currentUser: () => user,
    watch(uid, next, error) {
      const stream = {
        uid, error, stopped: false,
        emit(flags, metadata = {}) { next({ metadata, data: () => flags }); }
      };
      streams.push(stream);
      return () => { stream.stopped = true; };
    },
    onChange: ({ confirmed }) => changes.push([access.grants('cadParametric'), confirmed])
  });
  return { access, streams, changes, login(next) { user = next; access.refresh(); } };
}

test('no read before CAD or for guests, anonymous and unverified users', () => {
  const { access, streams, login } = setup();
  access.refresh();
  login(null);
  access.request();
  login({ ...verified, isAnonymous: true });
  login({ ...verified, emailVerified: false });
  assert.equal(access.ticket('cadParametric'), null);
  assert.equal(streams.length, 0);
});

test('one listener per account; require an explicit boolean confirmed by the server', () => {
  const { access, streams } = setup();
  access.request();
  access.request();
  assert.equal(streams.length, 1);
  const [stream] = streams;
  for (const flags of [undefined, {}, { cadParametric: 'true' }, { cadParametric: false }]) {
    stream.emit(flags);
    assert.equal(access.grants('cadParametric'), false);
  }
  stream.emit(enabled, { fromCache: true });
  assert.equal(access.grants('cadParametric'), false);
  stream.emit(enabled, { hasPendingWrites: true });
  assert.equal(access.grants('cadParametric'), false);
  stream.emit(enabled);
  assert.equal(access.grants('cadParametric'), true);
  assert.equal(access.grants('sync'), false);
});

test('temporary disconnection differs from confirmed revocation', () => {
  const { access, streams, changes } = setup();
  access.request();
  const [stream] = streams;
  stream.emit(enabled);
  const check = access.ticket('cadParametric');
  stream.emit(enabled, { fromCache: true });
  assert.equal(check(), false);
  assert.deepEqual(changes.at(-1), [false, false]);
  stream.emit(enabled);
  stream.emit(undefined);
  assert.equal(check(), false);
  assert.deepEqual(changes.at(-1), [false, true]);
});

test('account changes invalidate pending opens and ignore late responses', () => {
  const { access, streams, login } = setup();
  access.request();
  streams[0].emit(enabled);
  const check = access.ticket('cadParametric');
  login({ ...verified, uid: 'b' });
  assert.equal(streams[0].stopped, true);
  streams[0].emit(enabled);
  assert.equal(access.grants('cadParametric'), false);
  streams[1].emit(enabled);
  assert.equal(check(), false);
  assert.equal(access.grants('cadParametric'), true);
  login(null);
  assert.equal(streams[1].stopped, true);
  assert.equal(access.grants('cadParametric'), false);
});

test('a failed listener denies access and can retry on the next CAD menu open', () => {
  const { access, streams } = setup();
  access.request();
  streams[0].emit(enabled);
  streams[0].error();
  assert.equal(access.grants('cadParametric'), false);
  access.request();
  assert.equal(streams.length, 2);
});

test('a revoked grant cannot resume a pending open if re-enabled for the same account', () => {
  const { access, streams } = setup();
  access.request();
  streams[0].emit(enabled);
  const pending = access.ticket('cadParametric');
  streams[0].emit({ ...enabled, other: true });
  assert.equal(pending(), true);
  streams[0].emit({ cadParametric: false });
  streams[0].emit(enabled);
  assert.equal(pending(), false);
  assert.equal(access.ticket('cadParametric')(), true);
});
