"""Bandomieji vaizdai: EAN-13 brūkšninis kodas netikrai kamerai ir didelė nuotrauka. Reikia Pillow."""
import sys
from PIL import Image, ImageDraw

out, code = sys.argv[1], '4771234567893'
L = '0001101 0011001 0010011 0111101 0100011 0110001 0101111 0111011 0110111 0001011'.split()
R = [''.join('10'[int(b)] for b in x) for x in L]
G = [x[::-1] for x in R]
parity = 'LLLLLL LLGLGG LLGGLG LLGGGL LGLLGG LGGLLG LGGGLL LGLGLG LGLGGL LGGLGL'.split()[int(code[0])]
bits = '101' + ''.join((L if p == 'L' else G)[int(n)] for p, n in zip(parity, code[1:7])) + '01010' + ''.join(R[int(n)] for n in code[7:]) + '101'
im = Image.new('RGB', (1280, 720), '#ddd')
d = ImageDraw.Draw(im)
for i, b in enumerate(bits):
    if b == '1':
        d.rectangle([402 + i * 5, 250, 406 + i * 5, 470], fill='#111')
im.save(f'{out}/bar.png')
Image.effect_noise((3000, 4000), 60).convert('RGB').save(f'{out}/p2.jpg')
