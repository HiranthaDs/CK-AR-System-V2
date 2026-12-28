export function employeeNumberRange(companyCode: string) {
  if (companyCode === 'CK') return { min: 1, max: 500 }
  if (companyCode === 'AR') return { min: 501, max: 1000 }
  return null
}
