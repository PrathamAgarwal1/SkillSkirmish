import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shiftBreakpoints, moveBreakpoints, toggleBreakpoint } from '../src/runtime/breakpoints.js';

const at = (...lines) => lines.map(line => ({ line, condition: '' }));
const change = (startLineNumber, startColumn, endLineNumber, endColumn, text) => ({ range: { startLineNumber, startColumn, endLineNumber, endColumn }, text });
const shift = (points, ...changes) => shiftBreakpoints(points, changes, 20).map(p => p.line);

test('typing in a line leaves breakpoints alone', () => {
    const points = at(3);
    assert.equal(shiftBreakpoints(points, [change(3, 2, 3, 2, 'x')], 20), points);
});

test('new lines above move a breakpoint down, below they do not', () => {
    assert.deepEqual(shift(at(3, 8), change(5, 4, 5, 4, '\n\n')), [3, 10]);
});

test('Enter at the start of the line takes the breakpoint along, at the end it stays', () => {
    assert.deepEqual(shift(at(3), change(3, 1, 3, 1, '\n')), [4]);
    assert.deepEqual(shift(at(3), change(3, 9, 3, 9, '\n    ')), [3]);
});

test('deleted lines take their breakpoints with them', () => {
    assert.deepEqual(shift(at(2, 4, 5, 9), change(3, 1, 5, 1, '')), [2, 3, 7]);
    assert.deepEqual(shift(at(3, 4), change(3, 5, 4, 8, '')), [3]);
});

test('joining two lines keeps one breakpoint', () => {
    assert.deepEqual(shift(at(3, 4), change(3, 9, 4, 1, '')), [3]);
});

test('several changes at once, like replace all', () => {
    assert.deepEqual(shift(at(1, 5, 9), change(2, 1, 2, 1, 'a\n'), change(7, 1, 7, 1, 'a\n')), [1, 6, 11]);
});

test('loading the file again keeps the lines', () => {
    assert.deepEqual(shift(at(3, 9), change(1, 1, 20, 5, 'a\nb\nc')), [3, 9]);
});

test('the condition moves along', () => {
    assert.deepEqual(shiftBreakpoints([{ line: 3, condition: 'i > 2' }], [change(1, 1, 1, 1, '\n')], 20), [{ line: 4, condition: 'i > 2' }]);
});

test('toggle, and move to lines that can stop', () => {
    assert.deepEqual(toggleBreakpoint(at(5), 2).map(p => p.line), [2, 5]);
    assert.deepEqual(toggleBreakpoint(at(2, 5), 5).map(p => p.line), [2]);
    assert.deepEqual(moveBreakpoints(at(2, 4, 9), [[2, 4], [9, null]]).map(p => p.line), [4]);
});
