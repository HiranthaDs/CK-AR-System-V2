// CK's existing ERP catalogue WhatsApp contact, international format.
export const whatsapp = 'https://wa.me/94712374024'

export function enquiry(product, colour, quantity, link) {
  const message = [
    'Hello CK Plastic,',
    '',
    'I would like to enquire about the following product:',
    '',
    'Product: ' + product.name,
    'Product Code: ' + product.sku,
    'Category: ' + product.category,
    ...(colour ? ['Selected Colour: ' + colour] : []),
    ...(quantity ? ['Required Quantity: ' + quantity] : []),
    'Product Link: ' + link,
    '',
    'Please provide more information about availability and pricing.',
    '',
    'Thank you.',
  ].join('\n')
  return whatsapp + '?text=' + encodeURIComponent(message)
}
