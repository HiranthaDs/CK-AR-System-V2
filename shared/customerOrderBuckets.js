const buckets = {
  pending: ['pending'],
  waiting: ['confirmed', 'ready'],
  partially_released: ['in_progress'],
  completed: ['completed'],
  cancelled: ['cancelled'],
}

/** @param {string | null} bucket
 * @returns {readonly string[] | null}
 */
export function customerOrderStatusesForBucket(bucket) {
  return typeof bucket === 'string' && Object.prototype.hasOwnProperty.call(buckets, bucket)
    ? buckets[bucket]
    : null
}
