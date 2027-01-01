const dayMs = 24 * 60 * 60 * 1000

export function recentlyActive(latestActivity, now = Date.now()) {
  const cutoff = now - 30 * dayMs
  return key => (latestActivity.get(key) ?? -Infinity) >= cutoff
}

export function peopleByActivity(latestActivity, follows) {
  return (a, b) => {
    const activityA = latestActivity.get(a.key) ?? 0
    const activityB = latestActivity.get(b.key) ?? 0
    return Math.floor(activityB / dayMs) - Math.floor(activityA / dayMs)
      || Number(follows.has(b.key)) - Number(follows.has(a.key))
      || activityB - activityA
      || a.name.localeCompare(b.name)
      || a.key.localeCompare(b.key)
  }
}

// The dialog and inline mention picker share the same name/key matching.
export function matchesPerson(query, name, key) {
  const needle = query.trim().toLowerCase()
  return name.toLowerCase().includes(needle) || key.toLowerCase().includes(needle)
}
