import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { createUpdateBatcher } from '../src/collab/updateBatcher.js';

test('typing is sent in a few messages, and nothing is lost', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const mine = new Y.Doc();
    const theirs = new Y.Doc();
    let messages = 0;
    const batch = createUpdateBatcher((update) => { messages++; Y.applyUpdate(theirs, update); }, 40);
    mine.on('update', update => batch.add(update));

    const text = 'const answer = 42;';
    for (const letter of text) {
        mine.getText('monaco').insert(mine.getText('monaco').length, letter);
        t.mock.timers.tick(10);
    }
    batch.flush();
    assert.equal(theirs.getText('monaco').toString(), text);
    assert.ok(messages <= 5, `${messages} messages for ${text.length} letters`);
});

test('flushing an empty batch sends nothing', () => {
    createUpdateBatcher(() => assert.fail('nothing to send')).flush();
});
