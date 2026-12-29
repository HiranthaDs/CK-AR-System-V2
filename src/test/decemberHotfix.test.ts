import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '../lib/api'
import { attendanceInterval } from '../lib/attendanceRefresh'
import { companyBrand } from '../lib/brand'
import { invoiceCompany } from '../lib/invoiceBrand'
import { localIsoDate, localIsoMonth } from '../lib/format'
import { autoChipStockNameForConversion } from '../lib/conversionSetup'
import { fetchStaffRows } from '../lib/staffRows'

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('December client fixes', () => {
  it('uses the Colombo month at the UTC boundary', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-30T18:30:00Z'))
    expect(localIsoDate()).toBe('2026-12-01')
    expect(localIsoMonth()).toBe('2026-12')
  })
  it('uses bounded company intervals, including disabled', () => {
    expect([undefined, 0, 1, 10, 15, 30, 60, 300].map(attendanceInterval))
      .toEqual([15000,false,15000,10000,15000,30000,60000,15000])
  })
  it('keeps AR invoice details independent of CK defaults', () => {
    expect(companyBrand('ar').url).not.toBe(companyBrand('CK').url)
    expect(invoiceCompany({code:'AR',name:'AR Plastics'})).toMatchObject({name:'AR Plastics',phone:'',address:'',email:''})
  })
  it('removes automatic prefixes from both conversion inputs', () => {
    expect(autoChipStockNameForConversion('Auto ABS Bulk to Auto ABS Chip')).toBe('ABS Chip')
    expect(autoChipStockNameForConversion('Auto ABS')).toBe('ABS Chip')
  })
  it('reads past estimated counts and rejects repeated IDs', async () => {
    const list = vi.spyOn(api, 'list')
    const first = {items:[{id:'a'}],total:1,page:1,pages:1,page_size:1,total_is_estimate:true}
    list.mockResolvedValueOnce(first).mockResolvedValueOnce({...first,items:[],page:2})
    const read = () => fetchStaffRows('/daily-work',{},new AbortController().signal,true)
    expect(await read()).toHaveLength(1)
    list.mockResolvedValueOnce(first).mockResolvedValueOnce({...first,page:2})
    await expect(read()).rejects.toThrow('Duplicate records')
  })
})
