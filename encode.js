// The MCQR1 format and the QR codes it is made of, as in shared/src/MultiColorCodec.kt and
// shared/src/DrawnCode.kt. Unlike a QR library, this encoder remembers which module holds which
// bit, so that the page can show each letter's bits moving to their real places.

const utf8 = new TextEncoder()
export const bytesOf = text => utf8.encode(text)

/** CRC-32 (IEEE 802.3) of the text's UTF-8 bytes, as 8 uppercase hex digits. */
export function crc32Hex(text) {
  let crc = 0xffffffff
  for (const byte of bytesOf(text)) {
    crc ^= byte
    for (let i = 0; i < 8; i++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1
  }
  return (~crc >>> 0).toString(16).toUpperCase().padStart(8, '0')
}

/** The text as parts with the same number of bytes each: `{header, payload}`. */
export function split(text, parts = 3) {
  const checksum = crc32Hex(text)
  const chars = [...text]
  const before = [0] // bytes before each character
  for (const char of chars) before.push(before.at(-1) + bytesOf(char).length)
  let at = 0
  const cuts = Array.from({ length: parts + 1 }, (_, i) => {
    const target = Math.floor(before.at(-1) * i / parts)
    while (at < chars.length && Math.abs(before[at + 1] - target) <= Math.abs(before[at] - target)) at++
    return at
  })
  const payloads = Array.from({ length: parts }, (_, i) => chars.slice(cuts[i], cuts[i + 1]).join(''))
  const longest = Math.max(...payloads.map(it => bytesOf(it).length))
  return payloads.map((payload, i) => ({
    header: `MCQR1|${'0'.repeat(longest - bytesOf(payload).length)}${i + 1}/${parts}|${checksum}|`,
    payload
  }))
}

/** One decoded QR text as `{index, total, checksum, header, payload}`, or null if it is not a part. */
export function parsePart(raw) {
  const match = /^(MCQR1\|(\d+)\/(\d+)\|([0-9A-Fa-f]{8})\|)([^]*)$/.exec(raw)
  if (!match) return null
  const index = +match[2], total = +match[3]
  if (index < 1 || index > total) return null
  return { index, total, checksum: match[4].toUpperCase(), header: match[1], payload: match[5] }
}

/** The text of decoded parts in any order, or null if one is missing or the checksum is wrong. */
export function combine(raws) {
  const parts = raws.map(raw => raw == null ? null : parsePart(raw))
  if (!parts.length || parts.some(it => !it)) return null
  const { total, checksum } = parts[0]
  if (parts.length !== total || parts.some(it => it.total !== total || it.checksum !== checksum)) return null
  parts.sort((a, b) => a.index - b.index)
  if (parts.some((it, i) => it.index !== i + 1)) return null
  const text = parts.map(it => it.payload).join('')
  return crc32Hex(text) === checksum ? text : null
}

// Versions 1 to 12, up to 65 modules a side: enough for the longest text the page takes
const LEVELS = [ // strongest first
  { name: 'H', percent: 30, bits: 2,
    ecc: [17, 28, 22, 16, 22, 28, 26, 26, 24, 28, 24, 28], blocks: [1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11] },
  { name: 'Q', percent: 25, bits: 3,
    ecc: [13, 22, 18, 26, 18, 24, 18, 22, 20, 24, 28, 26], blocks: [1, 1, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10] },
  { name: 'M', percent: 15, bits: 0,
    ecc: [10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22], blocks: [1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8] },
  { name: 'L', percent: 7, bits: 1,
    ecc: [7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24], blocks: [1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4] }
]
const MAX_VERSION = 12

function alignmentCenters(version) {
  if (version === 1) return []
  const last = version * 4 + 10
  return version < 7 ? [6, last] : [6, (6 + last) / 2, last]
}

/** Codewords of data and error correction together. */
function codewordsIn(version) {
  let bits = (16 * version + 128) * version + 64
  if (version >= 2) {
    const count = Math.floor(version / 7) + 2
    bits -= (25 * count - 10) * count - 55
    if (version >= 7) bits -= 36
  }
  return bits >> 3
}

const dataCodewords = (version, level) =>
  codewordsIn(version) - level.ecc[version - 1] * level.blocks[version - 1]

const EXP = new Uint8Array(510), LOG = new Uint8Array(256)
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = EXP[i + 255] = x
  LOG[x] = i
  x = x << 1 ^ (x >> 7) * 0x11d
}
const times = (a, b) => a && b ? EXP[LOG[a] + LOG[b]] : 0

function errorCorrection(data, degree) {
  let generator = [1]
  for (let i = 0; i < degree; i++) {
    const next = [...generator, 0]
    for (let j = 0; j < generator.length; j++) next[j + 1] ^= times(generator[j], EXP[i])
    generator = next
  }
  const rest = new Uint8Array(degree)
  for (const byte of data) {
    const factor = byte ^ rest[0]
    rest.copyWithin(0, 1)
    rest[degree - 1] = 0
    for (let i = 0; i < degree; i++) rest[i] ^= times(generator[i + 1], factor)
  }
  return rest
}

const MASKS = [
  (x, y) => (x + y) % 2 === 0,
  (x, y) => y % 2 === 0,
  (x, y) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => x * y % 2 + x * y % 3 === 0,
  (x, y) => (x * y % 2 + x * y % 3) % 2 === 0,
  (x, y) => ((x + y) % 2 + x * y % 3) % 2 === 0
]

/** How hard a pattern is to scan, by the four rules of the QR standard. */
function penalty(dark, size) {
  let score = 0
  for (const at of [(a, b) => a * size + b, (a, b) => b * size + a]) {
    for (let a = 0; a < size; a++) {
      let run = 0, last = -1, window = 0
      for (let b = 0; b < size; b++) {
        const value = dark[at(a, b)]
        run = value === last ? run + 1 : 1
        last = value
        if (run === 5) score += 3
        else if (run > 5) score++
        window = (window << 1 | value) & 0x7ff
        if (b >= 10 && (window === 0x5d0 || window === 0x05d)) score += 40
      }
    }
  }
  let count = 0
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = y * size + x
    count += dark[i]
    if (x && y && dark[i] === dark[i - 1] && dark[i] === dark[i - size] && dark[i] === dark[i - size - 1]) score += 3
  }
  return score + Math.floor(Math.abs(count * 20 / (size * size) - 10)) * 10
}

/**
 * [text] as a QR code: `{size, dark, textModules, textBits}`. `textModules[i]` is the module that
 * holds bit i of the text's UTF-8 bytes, and `textBits[i]` that bit before masking.
 */
function encode(text, version, level, isUtf8) {
  const size = version * 4 + 17
  const bytes = bytesOf(text)
  const bits = []
  const push = (value, length) => { for (let i = length - 1; i >= 0; i--) bits.push(value >> i & 1) }
  if (isUtf8) push(0x71a, 12) // "what follows is UTF-8"
  push(4, 4)
  push(bytes.length, version < 10 ? 8 : 16)
  const textStart = bits.length
  for (const byte of bytes) push(byte, 8)
  const capacity = dataCodewords(version, level) * 8
  push(0, Math.min(4, capacity - bits.length))
  while (bits.length % 8) bits.push(0)
  for (let pad = 0xec; bits.length < capacity; pad ^= 0xec ^ 0x11) push(pad, 8)
  const data = Uint8Array.from({ length: capacity / 8 }, (_, i) => bits.slice(i * 8, i * 8 + 8).reduce((a, b) => a << 1 | b))

  // Cut into blocks, each with its own error correction, then dealt out in turns
  const blockCount = level.blocks[version - 1], degree = level.ecc[version - 1]
  const shortLength = Math.floor(data.length / blockCount)
  const shortBlocks = blockCount - data.length % blockCount
  const blocks = []
  for (let i = 0, start = 0; i < blockCount; i++) {
    const length = shortLength + (i >= shortBlocks ? 1 : 0)
    const part = data.subarray(start, start + length)
    blocks.push({ start, part, ecc: errorCorrection(part, degree) })
    start += length
  }
  const codewords = [] // [value, index in data or -1]
  for (let i = 0; i <= shortLength; i++) for (const { start, part } of blocks) if (i < part.length) codewords.push([part[i], start + i])
  for (let i = 0; i < degree; i++) for (const { ecc } of blocks) codewords.push([ecc[i], -1])

  const dark = new Uint8Array(size * size), fixed = new Uint8Array(size * size)
  const set = (x, y, value) => { dark[y * size + x] = value ? 1 : 0; fixed[y * size + x] = 1 }
  for (let i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0) }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      const x = cx + dx, y = cy + dy, ring = Math.max(Math.abs(dx), Math.abs(dy))
      if (x >= 0 && x < size && y >= 0 && y < size) set(x, y, ring !== 2 && ring !== 4)
    }
  }
  const centers = alignmentCenters(version)
  for (const cx of centers) for (const cy of centers) {
    if (cx === 6 && cy === 6 || cx === 6 && cy === size - 7 || cx === size - 7 && cy === 6) continue
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1)
  }
  if (version >= 7) {
    let rest = version
    for (let i = 0; i < 12; i++) rest = rest << 1 ^ (rest >> 11) * 0x1f25
    const value = version << 12 | rest
    for (let i = 0; i < 18; i++) {
      const a = size - 11 + i % 3, b = Math.floor(i / 3)
      set(a, b, value >> i & 1)
      set(b, a, value >> i & 1)
    }
  }
  const drawFormat = mask => {
    const value = level.bits << 3 | mask
    let rest = value
    for (let i = 0; i < 10; i++) rest = rest << 1 ^ (rest >> 9) * 0x537
    const format = (value << 10 | rest) ^ 0x5412
    const bit = i => format >> i & 1
    for (let i = 0; i <= 5; i++) set(8, i, bit(i))
    set(8, 7, bit(6))
    set(8, 8, bit(7))
    set(7, 8, bit(8))
    for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i))
    for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i))
    for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i))
    set(8, size - 8, 1)
  }
  drawFormat(0)

  const moduleOfDataBit = new Int32Array(capacity)
  let next = 0
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    for (let step = 0; step < size; step++) for (let j = 0; j < 2; j++) {
      const x = right - j
      const y = (right + 1 & 2) === 0 ? size - 1 - step : step
      const at = y * size + x
      if (fixed[at] || next >= codewords.length * 8) continue
      const [value, index] = codewords[next >> 3]
      dark[at] = value >> 7 - (next & 7) & 1
      if (index >= 0) moduleOfDataBit[index * 8 + (next & 7)] = at
      next++
    }
  }

  const flip = mask => { for (let i = 0; i < dark.length; i++) if (!fixed[i] && MASKS[mask](i % size, Math.floor(i / size))) dark[i] ^= 1 }
  let best = 0, least = Infinity
  for (let mask = 0; mask < 8; mask++) {
    flip(mask)
    drawFormat(mask)
    const score = penalty(dark, size)
    if (score < least) { least = score; best = mask }
    flip(mask)
  }
  flip(best)
  drawFormat(best)
  return {
    size, dark,
    textModules: moduleOfDataBit.subarray(textStart, textStart + bytes.length * 8),
    textBits: Uint8Array.from(bits.slice(textStart, textStart + bytes.length * 8))
  }
}

/** [text], which must be ASCII, as one ordinary QR code, or null if it is too long. */
export function makePlainCode(text) {
  const level = LEVELS.find(it => it.name === 'M')
  for (let version = 1; version <= MAX_VERSION; version++) {
    const needed = 4 + (version < 10 ? 8 : 16) + text.length * 8
    if (needed <= dataCodewords(version, level) * 8) return encode(text, version, level, false)
  }
  return null
}

/** The three layers of [text], with the strongest error correction that fits, as the app does it. */
export function makeCode(text) {
  const parts = split(text)
  const isUtf8 = /[^\x00-\x7f]/.test(text)
  const length = bytesOf(parts[0].header + parts[0].payload).length
  for (const level of LEVELS) for (let version = 1; version <= MAX_VERSION; version++) {
    const needed = (isUtf8 ? 12 : 0) + 4 + (version < 10 ? 8 : 16) + length * 8
    if (needed > dataCodewords(version, level) * 8) continue
    const layers = parts.map(it => encode(it.header + it.payload, version, level, isUtf8))
    return { parts, layers, size: layers[0].size, percent: level.percent }
  }
  return null
}
