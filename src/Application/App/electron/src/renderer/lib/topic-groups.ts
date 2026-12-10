// Which topic groups are collapsed in the Topics view, kept on this
// computer by group name (a group's id changes when a consolidation is
// applied again; its name usually doesn't). The ungrouped topics ("Other")
// have the key ''.

const KEY = 'preachit.topicGroupsCollapsed';

export function groupKey(group: { id: number | null; name: string }): string {
  return group.id === null ? '' : group.name;
}

export function loadCollapsedGroups(): string[] {
  try {
    const value = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

export function saveCollapsedGroups(keys: string[]) {
  if (keys.length) localStorage.setItem(KEY, JSON.stringify(keys));
  else localStorage.removeItem(KEY);
}
