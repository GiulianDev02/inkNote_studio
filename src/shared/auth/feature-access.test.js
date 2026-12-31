import test from 'node:test';
import assert from 'node:assert/strict';
import { createFeatureAccess } from './feature-access.js';

const tester = { uid: 'a', emailVerified: true };
const allowed = { cadParametric: true };
const cad = 'cad.parametric';

function setup(user = tester, development = false) {
  let profile = user?.uid;
  const streams = [];
  const features = createFeatureAccess({
    development,
    currentUser: () => user,
    activeUid: () => profile,
    watch(uid, next) {
      const stream = {
        uid, stopped: false,
        emit(data, metadata = {}) { next({ metadata, data: () => data }); }
      };
      streams.push(stream);
      return () => { stream.stopped = true; };
    }
  });
  return {
    features, streams,
    authenticate(next) { user = next; features.refresh(); },
    activate(uid) { profile = uid; features.refresh(); }
  };
}

test('local CAD and cloud prerequisites stay independent of the beta and of development', () => {
  for (const development of [false, true]) {
    for (const [user, account, verified] of [
      [null, false, false],
      [{ emailVerified: true }, false, false],
      [{ ...tester, isAnonymous: true }, false, false],
      [{ ...tester, emailVerified: false }, true, false],
      [{ ...tester, emailVerified: 'true' }, true, false],
      [tester, true, true]
    ]) {
      const { features, streams } = setup(user, development);
      assert.equal(features.canUse('cad.base'), true);
      assert.equal(features.canUse('cloud.account'), account);
      assert.equal(features.canUse('cloud.share'), verified);
      assert.equal(features.canUse('cloud.sync'), verified);
      assert.equal(features.canUse(cad), development);
      features.request('cloud.sync');
      features.request('cloud.share');
      assert.equal(streams.length, 0);
    }
  }
});

test('only the parametric demo bypasses the beta in development, even without login', () => {
  const { features, streams, authenticate } = setup(null, true);
  const changes = [];
  features.subscribe(cad, value => changes.push(value));
  features.request(cad);
  assert.equal(features.ticket(cad)(), true);
  assert.equal(features.ticket('cloud.sync'), null);
  authenticate(tester);
  features.request(cad);
  assert.deepEqual(changes, [true]);
  assert.equal(streams.length, 0);
});

test('unknown keys are denied even when the beta document contains matching flags', () => {
  const { features, streams } = setup();
  features.request(cad);
  streams[0].emit({ ...allowed, admin: true, 'cad.exportDxf': true });
  assert.equal(features.canUse(cad), true);
  for (const key of ['admin', 'cadParametric', 'cad.exportDxf', 'toString', '__proto__']) {
    assert.equal(features.canUse(key), false);
    assert.equal(features.ticket(key), null);
  }
});

test('reading and observing do not start a watch; losing confirmation is not a revocation', () => {
  const { features, streams } = setup();
  const changes = [];
  const stop = features.subscribe(cad, (value, { confirmed }) => changes.push([value, confirmed]));
  assert.equal(features.ticket(cad), null);
  features.refresh();
  assert.equal(streams.length, 0);
  features.request(cad);
  features.request(cad);
  assert.equal(streams.length, 1);
  streams[0].emit(allowed);
  streams[0].emit(allowed, { fromCache: true });
  features.refresh();
  assert.equal(features.ticket(cad), null);
  streams[0].emit(undefined);
  assert.deepEqual(changes, [[false, false], [true, true], [false, false], [false, true]]);
  stop();
  streams[0].emit(allowed);
  assert.equal(changes.length, 4);
});

test('a different Firebase user immediately loses the previous grant until their library is active', () => {
  const { features, streams, authenticate, activate } = setup();
  features.request(cad);
  streams[0].emit(allowed);
  const pending = features.ticket(cad);
  authenticate({ ...tester, uid: 'b' });
  assert.equal(streams[0].stopped, true);
  assert.equal(streams.length, 1);
  assert.equal(features.canUse(cad), false);
  activate('b');
  assert.equal(streams[1].uid, 'b');
  streams[1].emit(allowed);
  assert.equal(features.canUse(cad), true);
  assert.equal(pending(), false);
  authenticate(null);
  assert.equal(features.canUse(cad), false);
});

test('cloud observers and pending checks follow authentication without reading beta data', () => {
  const { features, streams, authenticate } = setup();
  const changes = [];
  const stop = features.subscribe('cloud.sync', value => changes.push(value));
  const pending = features.ticket('cloud.share');
  authenticate({ ...tester, uid: 'b', emailVerified: false });
  assert.equal(pending(), false);
  assert.equal(features.canUse('cloud.share'), false);
  stop();
  authenticate(tester);
  assert.deepEqual(changes, [true, false]);
  assert.equal(streams.length, 0);
});

test('sync and sending wait until both identity sources agree, in either transition order', () => {
  for (const first of ['authenticate', 'activate']) {
    const app = setup();
    const { features } = app;
    const keys = ['cloud.account', 'cloud.share', 'cloud.sync'];
    const previous = keys.map(key => features.ticket(key));
    const change = {
      authenticate: () => app.authenticate({ ...tester, uid: 'b' }),
      activate: () => app.activate('b')
    };
    change[first]();
    for (const key of keys) {
      assert.equal(features.canUse(key), false);
      assert.equal(features.ticket(key), null);
    }
    change[first === 'activate' ? 'authenticate' : 'activate']();
    for (const key of keys) assert.equal(features.canUse(key), true);
    for (const check of previous) assert.equal(check(), false);
    assert.equal(app.streams.length, 0);
  }
});

test('re-login, reactivation or renewed verification does not revive pending cloud operations', () => {
  for (const key of ['cloud.share', 'cloud.sync']) {
    const { features, authenticate, activate } = setup();
    for (const invalidate of [
      () => authenticate(null),
      () => activate(null),
      () => authenticate({ ...tester, emailVerified: false })
    ]) {
      const check = features.ticket(key);
      authenticate({ ...tester });
      assert.equal(check(), true);
      invalidate();
      authenticate(tester);
      activate(tester.uid);
      assert.equal(features.canUse(key), true);
      assert.equal(check(), false);
    }
  }
});

test('a verified sender needs no beta grant and losing verification does not block account lookup', () => {
  const { features, authenticate, streams } = setup();
  const changes = [];
  features.subscribe('cloud.share', allowed => changes.push(allowed));
  features.request(cad);
  streams[0].emit({});
  assert.equal(features.canUse(cad), false);
  assert.equal(features.canUse('cloud.share'), true);
  authenticate({ ...tester, emailVerified: false });
  assert.equal(features.canUse('cloud.account'), true);
  assert.equal(features.ticket('cloud.share'), null);
  assert.deepEqual(changes, [true, false]);
});
