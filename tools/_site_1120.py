# -*- coding: utf-8 -*-
import io, sys

def patch(path, pairs):
    s = io.open(path, encoding='utf-8').read()
    for old, new, label in pairs:
        if old not in s:
            print('MISS', path, label)
            sys.exit(1)
        s = s.replace(old, new, 1)
        print('ok  ', path, label)
    io.open(path, 'w', encoding='utf-8').write(s)

patch('src/pi.js', [
    (
        "      email: seller.email || '',\n      bank: seller.bank || {},",
        "      email: seller.email || '',\n      website: seller.website || '',\n      bank: seller.bank || {},",
        'sellerDisplay website',
    ),
    (
        "<span>${escapeHtml([seller.contact, seller.phone, seller.email].filter(Boolean).join('  ·  '))}</span>",
        "<span>${escapeHtml([seller.contact, seller.phone, seller.email, seller.website].filter(Boolean).join('  ·  '))}</span>",
        'pi brand line',
    ),
])

patch('src/docs.js', [
    (
        "    const bits = [seller.addressEn || seller.address || '', seller.phone || '', seller.email || ''].filter(Boolean);",
        "    const bits = [seller.addressEn || seller.address || '', seller.phone || '', seller.email || '', seller.website || ''].filter(Boolean);",
        'doc brand line',
    ),
])
print('done')
