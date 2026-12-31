import { expect, it } from 'vitest'
import { productionHours, splitKilograms } from '../lib/productionInputs'

it('distributes the complete batch without creating an extra milligram of stock', () => {
  expect(splitKilograms(1, 3)).toEqual([0.333334, 0.333333, 0.333333])
  expect(splitKilograms(7.5, 2)).toEqual([3.75, 3.75])
})
it('computes hours for normal, overnight and invalid equal times', () => {
  expect(productionHours('09:00', '17:20')).toBe(8.33)
  expect(productionHours('23:55', '00:05')).toBe(0.17)
  expect(productionHours('07:00', '07:00')).toBe(0)
})
