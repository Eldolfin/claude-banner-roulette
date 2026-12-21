// Port of al-kot/pi-banner-roulette: plays a random PIB1 banner (banners/*.bin)
// above the prompt until the first prompt; /banner rolls another.
import type { EngineInterface, Register } from 'claude-code'

// Minimal zlib inflate (RFC 1950/1951): the module has no Node, so no node:zlib.
function inflate(src: Uint8Array, size: number): Uint8Array {
  const out = new Uint8Array(size)
  let pos = 2, bit = 0, n = 0
  const bits = (k: number) => {
    let v = 0
    for (let i = 0; i < k; i++) {
      v |= ((src[pos] >> bit) & 1) << i
      if (++bit === 8) (bit = 0), pos++
    }
    return v
  }
  const table = (lens: number[]) => {
    const count = new Array(16).fill(0), offs = [0], sym: number[] = []
    for (const l of lens) count[l]++
    count[0] = 0
    for (let i = 1; i < 16; i++) offs[i] = offs[i - 1] + count[i - 1]
    lens.forEach((l, s) => l && (sym[offs[l]++] = s))
    return { count, sym }
  }
  const decode = (t: { count: number[]; sym: number[] }) => {
    let code = 0, first = 0, index = 0
    for (let len = 1; len < 16; len++) {
      code |= bits(1)
      const c = t.count[len]
      if (code - first < c) return t.sym[index + code - first]
      index += c, first = (first + c) << 1, code <<= 1
    }
    throw new Error('bad huffman code')
  }
  const base = (ext: number[], start: number) => ext.reduce<number[]>((b, e, i) => (b.push(i ? b[i - 1] + (1 << ext[i - 1]) : start), b), [])
  const LEXT = [...Array(28)].map((_, i) => (i < 8 ? 0 : (i >> 2) - 1)).concat(0)
  const LBASE = base(LEXT, 3); LBASE[28] = 258
  const DEXT = [...Array(30)].map((_, i) => (i < 2 ? 0 : (i >> 1) - 1))
  const DBASE = base(DEXT, 1)
  let last = 0
  while (!last) {
    last = bits(1)
    const type = bits(2)
    if (type === 0) {
      if (bit) (bit = 0), pos++
      const len = src[pos] | (src[pos + 1] << 8)
      out.set(src.subarray(pos + 4, pos + 4 + len), n)
      pos += 4 + len, n += len
      continue
    }
    let lit, dist
    if (type === 1) {
      lit = table([...Array(288)].map((_, i) => (i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8)))
      dist = table(new Array(30).fill(5))
    } else {
      const hlit = bits(5) + 257, hdist = bits(5) + 1, hclen = bits(4) + 4
      const cl = new Array(19).fill(0)
      for (let i = 0; i < hclen; i++) cl[[16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15][i]] = bits(3)
      const clt = table(cl), lens: number[] = []
      while (lens.length < hlit + hdist) {
        const s = decode(clt)
        if (s < 16) lens.push(s)
        else if (s === 16) lens.push(...new Array(3 + bits(2)).fill(lens[lens.length - 1]))
        else lens.push(...new Array(s === 17 ? 3 + bits(3) : 11 + bits(7)).fill(0))
      }
      lit = table(lens.slice(0, hlit))
      dist = table(lens.slice(hlit))
    }
    for (;;) {
      const s = decode(lit)
      if (s < 256) out[n++] = s
      else if (s === 256) break
      else {
        const len = LBASE[s - 257] + bits(LEXT[s - 257]), d = decode(dist)
        const back = DBASE[d] + bits(DEXT[d])
        for (let i = 0; i < len; i++, n++) out[n] = out[n - back]
      }
    }
  }
  return out
}

type Banner = { w: number; h: number; durations: number[]; pixel: (f: number, x: number, y: number) => number }

// PIB1 (see al-kot/pi-banner-roulette README): header, then zlib(durations, palette, pixels).
function load(buf: Uint8Array): Banner {
  const u16 = (o: number) => buf[o] | (buf[o + 1] << 8)
  const [w, h, frames, pc, transparent] = [u16(4), u16(6), u16(8), u16(10), buf[12] & 1]
  const raw = inflate(buf.subarray(14), frames * 2 + pc * 3 + frames * w * h)
  const p = frames * 2, px = p + pc * 3
  return {
    w, h,
    durations: [...Array(frames)].map((_, i) => raw[i * 2] | (raw[i * 2 + 1] << 8)),
    // RGB of a pixel, -1 where palette index 0 is flagged transparent
    pixel: (f, x, y) => {
      const i = raw[px + f * w * h + y * w + x]
      return transparent && i === 0 ? -1 : (raw[p + i * 3] << 16) | (raw[p + i * 3 + 1] << 8) | raw[p + i * 3 + 2]
    },
  }
}

// Every frame as Raster cells, scaled (nearest pixel) to `rows` rows of half blocks.
function cells(b: Banner, rows: number): { columns: number; frames: string[] } {
  const columns = Math.max(1, Math.round((b.w * rows * 2) / b.h)), DEF = 0x01000000
  const frames = b.durations.map((_, f) => {
    const out = new Uint32Array(columns * rows * 3)
    const at = (x: number, y: number) => b.pixel(f, Math.floor((x * b.w) / columns), Math.floor((y * b.h) / (rows * 2)))
    for (let y = 0, c = 0; y < rows; y++)
      for (let x = 0; x < columns; x++, c += 3) {
        const top = at(x, y * 2), bot = at(x, y * 2 + 1)
        out.set(top < 0 && bot < 0 ? [0x20, DEF, DEF] : top < 0 ? [0x2584, bot, DEF] : [0x2580, top, bot < 0 ? DEF : bot], c)
      }
    return new Uint8Array(out.buffer).toBase64()
  })
  return { columns, frames }
}

let banner: Banner | undefined, frame = 0, shown = true, site: string | undefined, gen = 0
let view = { rows: 0, columns: 0, frames: [] as string[] }

async function roll($: EngineInterface) {
  const dir = `${$.plugin.root}/banners`
  const names = (await $.fs.list(dir)).filter(f => f.name.endsWith('.bin')).map(f => f.name)
  const pick = names[Math.floor(Math.random() * names.length)]
  const { base64 } = (await $.fs.read(`${dir}/${pick}`, { as: 'bytes' })) as { base64: string }
  banner = load(Uint8Array.fromBase64(base64))
  frame = 0, shown = true, view.rows = 0
  $.ui.invalidate('ui.render')
  const me = ++gen
  const tick = () => {
    if (me !== gen || !banner || banner.durations.length < 2) return
    $.clock.after(banner.durations[frame] || 100, () => {
      if (me !== gen || !banner) return
      frame = (frame + 1) % banner.durations.length
      if (shown && site && view.rows) void $.ui.blit({ requestId: site, key: 'banner', cells: view.frames[frame] })
      tick()
    })
  }
  tick()
  return pick.replace(/\.bin$/, '')
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'banner', description: 'Show a random animated banner' })
    await roll($)
    return next(e)
  })

  on('command.run', { command: 'banner' }, async $ => ({ text: `Banner: ${await roll($)}` }))

  on('prompt.submit', ($, e, next) => {
    if (shown && !e.command) (shown = false), $.ui.invalidate('ui.render')
    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, ($, e, next) => {
    if (!banner || !shown || e.props.hasSurvey || e.surface !== 'terminal') return next(e)
    const { Box, Raster } = $.ui.resolve(e)
    site = e.requestId
    const rows = Math.max(2, Math.min(banner.h / 2, e.props.maxRows))
    if (rows !== view.rows) view = { rows, ...cells(banner, rows) }
    return (
      <Box justifyContent="center">
        <Raster key="banner" columns={view.columns} rows={rows} cells={view.frames[frame]} />
      </Box>
    )
  })
}
