# Generates the VaultConnect icons without external libraries.
#   icons/{16,32,48,128}.png          blue V (extension page, unlocked state)
#   icons/state/off-{16,32}.png       grey V: not logged in
#   icons/state/locked-{16,32}.png    amber V (dark letter): logged in, vault locked
# Usage: python3 tools/make-icons.py icons
import struct, zlib, sys, os

BLUE, AMBER, GREY, WHITE, NAVY, INK = (23, 93, 220), (240, 180, 41), (140, 146, 156), (255, 255, 255), (22, 36, 58), (31, 35, 41)  # BLUE = Bitwarden blue #175DDC

def png(w, h, px):
    raw = b''.join(b'\x00' + bytes(px[y * w * 4:(y + 1) * w * 4]) for y in range(h))
    chunk = lambda t, d: struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 6, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b'')

def inside_rr(x, y, x0, y0, x1, y1, r):
    cx = min(max(x, x0 + r), x1 - r); cy = min(max(y, y0 + r), y1 - r)
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r

def dist_seg(px, py, ax, ay, bx, by):
    dx, dy = bx - ax, by - ay
    t = max(0, min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)))
    return ((px - ax - t * dx) ** 2 + (py - ay - t * dy) ** 2) ** 0.5

def shade(fx, fy, bg, lock, fg=WHITE):
    """Colour (rgb) and alpha (0/1) of one sample point in unit coordinates."""
    if lock:
        # Lock badge in the lower right: navy disc with a white padlock.
        cx, cy, R = 0.73, 0.73, 0.27
        d = ((fx - cx) ** 2 + (fy - cy) ** 2) ** 0.5
        if d <= R:
            body = inside_rr(fx, fy, cx - 0.115, cy - 0.005, cx + 0.115, cy + 0.15, 0.025)
            # Shackle: thick arch (outer radius .095, inner .045) above the body.
            rr = ((fx - cx) ** 2 + (fy - (cy - 0.01)) ** 2) ** 0.5
            ring = 0.045 <= rr <= 0.095 and fy <= cy
            return (WHITE if body or ring else NAVY), 1
        if d <= R + 0.05:
            return None, 0  # transparent gap separates badge from the V tile
    if not inside_rr(fx, fy, 0, 0, 1, 1, 0.22):
        return None, 0
    d = min(dist_seg(fx, fy, .27, .26, .5, .76), dist_seg(fx, fy, .73, .26, .5, .76))
    return (fg if d < .085 else bg), 1

def icon(s, bg=BLUE, lock=False, fg=WHITE):
    ss = 4  # supersampling
    px = []
    for y in range(s):
        for x in range(s):
            acc = [0, 0, 0]; a = 0
            for sy in range(ss):
                for sx in range(ss):
                    c, al = shade((x + (sx + .5) / ss) / s, (y + (sy + .5) / ss) / s, bg, lock, fg)
                    if al:
                        a += 1
                        for i in range(3): acc[i] += c[i]
            n = ss * ss
            px += [round(acc[i] / a) if a else 0 for i in range(3)] + [round(a / n * 255)]
    return png(s, s, px)

out = sys.argv[1]
for s in (16, 32, 48, 128):
    open(os.path.join(out, f'{s}.png'), 'wb').write(icon(s))
os.makedirs(os.path.join(out, 'state'), exist_ok=True)
for s in (16, 32):
    open(os.path.join(out, 'state', f'off-{s}.png'), 'wb').write(icon(s, GREY))
    open(os.path.join(out, 'state', f'locked-{s}.png'), 'wb').write(icon(s, AMBER, fg=INK))
