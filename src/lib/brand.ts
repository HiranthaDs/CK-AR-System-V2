import type { jsPDF } from 'jspdf'
import logoUrl from '../../Logo.png?inline'
import arLogo from '../../AR.png?inline'
import { getCompanyPortal } from './companyPortal'

export function companyBrand(code?: string) {
  const portal = getCompanyPortal(code ?? (typeof window === 'undefined' ? '' : window.location.pathname.split('/')[1]))
  return portal?.companyCode === 'AR'
    ? { code: 'AR', url: arLogo, ratio: 2040 / 540 }
    : { code: 'CK', url: logoUrl, ratio: 816 / 438 }
}

export function addBrandLogo(
  document: jsPDF,
  { x, y, maxWidth, maxHeight }: { x: number; y: number; maxWidth: number; maxHeight: number },
  code?: string,
) {
  const brand = companyBrand(code)
  const width = Math.min(maxWidth, maxHeight * brand.ratio)
  const height = width / brand.ratio
  document.addImage(brand.url, 'PNG', x, y + (maxHeight - height) / 2, width, height, undefined, 'FAST')
  return { width, height }
}
