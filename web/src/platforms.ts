// Keep platform identities stable when a view is filtered to a subset of the fleet.
const platformColors = [
  '#2875ec', '#e96619', '#00957f', '#9554df',
  '#dd3972', '#0288b6', '#8b9b21', '#b55d44',
  '#5860c8', '#c08809', '#268847', '#bc4fb4',
  '#407e97', '#b43639', '#616f23', '#745886',
]

export function platformColor(id: string, orderedIds: string[]) {
  return platformColors[orderedIds.indexOf(id) % platformColors.length] ?? '#65748c'
}
