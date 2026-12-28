import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findFiles, fuzzyScore } from '../src/utils/fuzzy.js';

const files = ['src/components/ide/WindowManager.jsx', 'src/window.js', 'README.md', 'src/pages/HomePage.jsx', 'src/App.jsx', 'manager/index.js'].map(path => ({ path }));
const best = (query) => findFiles(files, query)[0]?.path;

test('finds files by a few letters, a name or a folder', () => {
    assert.equal(best('wmj'), 'src/components/ide/WindowManager.jsx');
    assert.equal(best('app'), 'src/App.jsx');
    assert.equal(best('manager'), 'src/components/ide/WindowManager.jsx'); // names before folders
    assert.equal(best('manager/i'), 'manager/index.js');
    assert.equal(best('home page'), 'src/pages/HomePage.jsx');
});

test('nothing fits: nothing is shown', () => {
    assert.equal(fuzzyScore('xyz', 'README.md'), null);
    assert.deepEqual(findFiles(files, 'qqq'), []);
});

test('an empty search lists all files', () => {
    assert.equal(findFiles(files, '').length, files.length);
});
