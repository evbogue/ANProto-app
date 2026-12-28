// "Casey", "Casey and Robin", "Casey, Robin and 2 others"
export function peopleNames(names) {
  if (names.length <= 2) return names.join(' and ')
  const rest = names.length - 2
  return names.length === 3 ? `${names[0]}, ${names[1]} and ${names[2]}` : `${names[0]}, ${names[1]} and ${rest} others`
}
