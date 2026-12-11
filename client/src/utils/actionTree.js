// Small helpers for working with the self-referencing action tree
// (action.parentActionId -> another action.id, arbitrary depth).

export function getChildren(actions, parentId) {
  return actions.filter((a) => a.parentActionId === parentId);
}

// Total number of descendants at any depth — used to warn before a
// cascading delete.
export function countDescendants(actions, actionId) {
  const direct = getChildren(actions, actionId);
  return direct.reduce((sum, child) => sum + 1 + countDescendants(actions, child.id), 0);
}

// The open actions a list should show at its top level: every open action
// with no parent, plus every open sub-action whose parent is no longer open
// (completed, or missing). Without the second group, finishing a parent
// hid its unfinished sub-actions — they were only reachable by expanding a
// parent that no longer appears in any list.
export function getOpenListRoots(actions) {
  const byId = new Map(actions.map((a) => [a.id, a]));
  return actions.filter((a) => {
    if (a.status !== 'next') return false;
    if (a.parentActionId == null) return true;
    const parent = byId.get(a.parentActionId);
    return !parent || parent.status !== 'next';
  });
}

// Walks up from an action to the root, returning [root, ..., immediateParent]
// (not including the action itself). Used to build a breadcrumb like
// "Renovate Bathroom › Get quotes" in the completed-items history.
export function getAncestorChain(actions, action) {
  const chain = [];
  let current = action;
  const byId = new Map(actions.map((a) => [a.id, a]));
  const seen = new Set(); // guards against a corrupt/cyclic chain
  while (current && current.parentActionId != null && !seen.has(current.parentActionId)) {
    seen.add(current.parentActionId);
    const parent = byId.get(current.parentActionId);
    if (!parent) break;
    chain.unshift(parent);
    current = parent;
  }
  return chain;
}
