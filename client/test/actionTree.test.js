import test from 'node:test';
import assert from 'node:assert/strict';

import { getOpenListRoots, getAncestorChain, countDescendants } from '../src/utils/actionTree.js';

const a = (id, status, parentActionId = null, text = `#${id}`) => ({ id, status, parentActionId, text });

test('open sub-actions of a completed parent are listed at the top level', () => {
  const actions = [
    a(1, 'done'), // completed parent
    a(2, 'next', 1), // its open child: must be listed
    a(3, 'next', 2), // grandchild under an open child: reached by expanding #2
    a(4, 'done', 1), // completed child: not listed
    a(5, 'next'), // ordinary top-level action
    a(6, 'next', 5), // child of an open parent: reached by expanding #5
  ];
  assert.deepEqual(getOpenListRoots(actions).map((x) => x.id), [2, 5]);
});

test('every open action is reachable from the list', () => {
  const actions = [a(1, 'done'), a(2, 'done', 1), a(3, 'next', 2), a(4, 'next', 3), a(5, 'next'), a(6, 'next', 99)];
  const roots = new Set(getOpenListRoots(actions).map((x) => x.id));
  const reachable = new Set();
  const visit = (id) => {
    reachable.add(id);
    actions.filter((x) => x.parentActionId === id && x.status === 'next').forEach((c) => visit(c.id));
  };
  roots.forEach(visit);
  const open = actions.filter((x) => x.status === 'next').map((x) => x.id);
  assert.deepEqual([...reachable].sort(), open.sort());
});

test('ancestor chain and descendant count', () => {
  const actions = [a(1, 'next', null, 'Bathroom'), a(2, 'next', 1, 'Quotes'), a(3, 'next', 2, 'Call Sam')];
  assert.deepEqual(getAncestorChain(actions, actions[2]).map((x) => x.text), ['Bathroom', 'Quotes']);
  assert.equal(countDescendants(actions, 1), 2);
});
