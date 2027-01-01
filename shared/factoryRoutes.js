export const conversionSources = {
  Shredder: ['Pure'],
  Crusher: ['Shredded'],
  Washing: ['Crushed'],
  Dryer: ['Washed'],
  'Hopper Dryer': ['Crushed', 'Dried'],
  Pellet: ['Crushed', 'Hopper dried'],
}
export const productionSources = ['Hopper dried', 'Pellet']
export function acceptsMaterial(operation, stock) {
  if (operation === 'run') return productionSources.includes(stock.store)
  if (stock.store === 'Damaged')
    return ['Shredder','Crusher'].includes(operation) && stock.detail === operation
  return conversionSources[operation]?.includes(stock.store) ?? false
}
