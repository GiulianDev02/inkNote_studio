import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { saveBeforeLeave } from './save-before-leave.js';

describe('save before leaving an editor', () => {
  const notebook = { id: 'one' };
  const failed = {
    current: () => notebook, pending: () => false,
    save: async () => { throw new Error('transaction aborted'); }
  };

  it('keeps unsaved changes in memory on dismissal and requires explicit discard', async () => {
    assert.equal(await saveBeforeLeave(notebook, { ...failed, ask: () => 'stay' }), false);
    for (const allow of [false, true]) {
      assert.equal(await saveBeforeLeave(notebook, {
        ...failed, ask: () => 'discard', confirm: () => allow
      }), allow);
    }
  });

  it('exports from the current session without closing the notebook', async () => {
    let source;
    assert.equal(await saveBeforeLeave(notebook, {
      ...failed, ask: () => 'backup', backup: n => { source = n; }
    }), false);
    assert.equal(source, notebook);
  });

  it('retries and drains edits scheduled during the previous write', async () => {
    let writes = 0;
    assert.equal(await saveBeforeLeave(notebook, {
      ...failed, ask: () => 'retry',
      save: async () => { if (++writes === 1) throw new Error('quota'); },
      pending: () => writes === 2
    }), true);
    assert.equal(writes, 3);
  });

  it('does not close a different notebook after asynchronous recovery', async () => {
    let active = notebook;
    assert.equal(await saveBeforeLeave(notebook, {
      ...failed, current: () => active, ask: () => 'discard',
      confirm: () => { active = { id: 'two' }; return true; }
    }), false);
  });
});
