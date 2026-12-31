import { expect, it } from 'vitest'
import { customerOrderStatusesForBucket } from '../../shared/customerOrderBuckets.js'

it('maps the customer order tabs onto the existing workflow statuses', () => {
  expect(customerOrderStatusesForBucket('pending')).toEqual(['pending'])
  expect(customerOrderStatusesForBucket('waiting')).toEqual(['confirmed', 'ready'])
  expect(customerOrderStatusesForBucket('partially_released')).toEqual(['in_progress'])
  expect(customerOrderStatusesForBucket('completed')).toEqual(['completed'])
  expect(customerOrderStatusesForBucket('cancelled')).toEqual(['cancelled'])
  expect(customerOrderStatusesForBucket('unknown')).toBeNull()
})
