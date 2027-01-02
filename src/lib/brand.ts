import type { jsPDF } from 'jspdf'
import logoUrl from '../../Logo.png'
import arLogo from '../../AR.png'
import { getCompanyPortal } from './companyPortal'

export function companyBrand(code?: string) {
  const portal = getCompanyPortal(code ?? (typeof window === 'undefined' ? '' : window.location.pathname.split('/')[1]))
  return portal?.companyCode === 'AR'
    ? { code: 'AR', url: arLogo, ratio: 2040 / 540 }
    : { code: 'CK', url: logoUrl, ratio: 816 / 438 }
}

export async function addBrandLogo(
  document: jsPDF,
  { x, y, maxWidth, maxHeight }: { x: number; y: number; maxWidth: number; maxHeight: number },
  code?: string,
) {
  const brand = companyBrand(code)
  const width = Math.min(maxWidth, maxHeight * brand.ratio)
  const height = width / brand.ratio
  // PDF exports require embedded bytes. Keep those out of the app entry bundle.
  const image = brand.code === 'AR' ? await import('../../AR.png?inline') : await import('../../Logo.png?inline')
  document.addImage(image.default, 'PNG', x, y + (maxHeight - height) / 2, width, height, undefined, 'FAST')
  return { width, height }
}
