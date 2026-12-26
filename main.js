// Draws the stage for the place the page is scrolled to. Everything is a function of that place,
// so scrolling back runs the story backwards.

import { bytesOf, crc32Hex, makeCode, parsePart } from './encode.js'
import { PHOTO_CORNERS, countWrong, filmAndScan, perspective } from './scan.js'

const canvas = document.getElementById('stage'), g = canvas.getContext('2d')
const field = document.getElementById('message')
const sections = [...document.querySelectorAll('section')]
const calm = matchMedia('(prefers-reduced-motion: reduce)')

const PURE = [[255, 0, 0], [0, 255, 0], [0, 0, 255]]
// Easier to see on black, for as long as the layers are apart
const APART = [[255, 92, 80], [70, 214, 110], [104, 128, 255]]
const WHITE = [255, 255, 255]

const mix = (a, b, t) => a + (b - a) * t
const mixAll = (a, b, t) => a.map((it, i) => mix(it, b[i], t))
const clamp = t => Math.min(1, Math.max(0, t))
const smooth = t => t * t * (3 - 2 * t)
/** 0 before [from], 1 after [to], and gently between. */
const during = (t, from, to) => smooth(clamp((t - from) / (to - from)))
const rgb = color => `rgb(${color.map(Math.round).join()})`

let W = 0, H = 0
let story = null, layout = null, photo = null

/** Works out the whole way there and back for a message. */
function tell(message) {
  const code = makeCode(message)
  const result = filmAndScan(code)
  const read = result && result.raws.map(parsePart).sort((a, b) => a.index - b.index)
  story = {
    code, result,
    sent: glyphs(code.parts, code),
    read: result ? glyphs(read, code) : null,
    clean: code.layers.map(layer => Float32Array.from(layer.dark))
  }
  photo = null
  if (result) {
    const { side, planes } = result.photo
    photo = Object.assign(document.createElement('canvas'), { width: side, height: side })
    const image = new ImageData(side, side)
    for (let i = 0; i < side * side; i++) {
      for (let c = 0; c < 3; c++) image.data[i * 4 + c] = planes[c][i]
      image.data[i * 4 + 3] = 255
    }
    photo.getContext('2d').putImageData(image, 0, 0)
    story.seen = result.seen.map(plane => plane.map(it => it / 255))
    story.found = [0, 1, 2].map(layer => Float32Array.from(result.colors, it => it >> layer & 1))
    story.wrong = [0, 1, 2].map(layer => [...result.guess.keys()].filter(i => (result.guess[i] >> layer & 1) !== code.layers[layer].dark[i]))
  }
  fillIn(message)
  place()
}

/** The text as a reader sees it: a letter and the marks on it are one character. */
const segmenter = globalThis.Intl?.Segmenter && new Intl.Segmenter()
const characters = text => segmenter ? [...segmenter.segment(text)].map(it => it.segment) : [...text]

/** Every character of the parts, with where its bits are in the code. */
function glyphs(parts, code) {
  return parts.map((part, layer) => {
    let byte = 0
    const take = (text, isHeader) => characters(text).map(char => {
      const glyph = { char, isHeader, byte, bytes: bytesOf(char).length }
      byte += glyph.bytes
      return glyph
    })
    return { header: take(part.header, true), payload: take(part.payload, false), ...code.layers[layer] }
  })
}

function fillIn(message) {
  const { code, result } = story
  const live = {
    checksum: code.parts[0].header.split('|')[2],
    size: code.size, percent: code.percent, letter: [...message.trim()][0]
  }
  live.total = (3 * code.size ** 2).toLocaleString('en')
  live.wrongBefore = result ? countWrong(result.guess, code).toLocaleString('en') : '–'
  const after = result ? countWrong(result.colors, code) : null
  live.wrongAfter = after === 0 ? 'none' : after ?? '–'
  live.wrongAfterRest = after === 0 ? 'are wrong.' : `${after === 1 ? 'is' : 'are'} wrong, and the spare squares repair the rest.`
  live.checksumRead = result ? crc32Hex(result.text) : 'not read'
  for (const node of document.querySelectorAll('[data-live]')) node.textContent = live[node.dataset.live]
  document.getElementById('outcome').textContent = result
    ? 'They match, so this is the message, letter for letter.'
    : 'The simulated camera could not read this one. Try changing the message a little.'

  const bits = [...bytesOf(live.letter)].map(it => it.toString(2).padStart(8, '0')).join('')
  const box = document.getElementById('bits')
  box.replaceChildren(...[...bits].map(bit => Object.assign(document.createElement('i'), { className: bit === '1' ? 'lit' : '' })))
  box.setAttribute('aria-label', bits)
}

// ---- Layout

/** How much smaller to draw a character so that it stays in its place; 1 for all of the page's own font. */
const scales = new Map()
function scaleOf(char) {
  if (/^[ -~]$/.test(char)) return 1
  if (!scales.has(char)) {
    g.font = `500 100px ${FONT}`
    scales.set(char, Math.min(1, g.measureText('0').width / (g.measureText(char).width || 1)))
  }
  return scales.get(char)
}

const FONT = '"Martian Mono", ui-monospace, monospace'

/** Breaks the message into lines of whole words: the line and column of each character. */
function wrapWords(chars, columns) {
  const cells = []
  let line = 0, column = 0
  for (let i = 0; i < chars.length;) {
    let end = i
    while (end < chars.length && !/\s/.test(chars[end])) end++
    if (column && column + end - i > columns) { line++; column = 0 }
    for (; i < end; i++) {
      if (column >= columns) { line++; column = 0 }
      cells.push([line, column++])
    }
    for (; i < chars.length && /\s/.test(chars[i]); i++) {
      cells.push([line, column++])
      if (chars[i] === '\n') { line++; column = 0 }
    }
  }
  return { cells, lines: line + 1, width: Math.max(1, ...cells.map(([, c], i) => /\s/.test(chars[i]) ? 0 : c + 1)) }
}

/** Finds a place for everything on a stage of this size. */
function place() {
  const { sent, code } = story
  g.font = `500 100px ${FONT}`
  const advance = g.measureText('0').width / 100
  const pad = Math.max(16, Math.min(W, H) * .07), w = W - 2 * pad, h = H - 2 * pad

  // The message, as large as fits
  const chars = sent.flatMap(part => part.payload.map(it => it.char))
  let message
  for (let size = Math.min(64, w / 7); ; size *= .95) {
    const wrapped = wrapWords(chars, Math.max(1, Math.floor(w / (size * advance))))
    if (wrapped.lines * size * 1.6 > h && size > 5) continue
    const x = (W - wrapped.width * size * advance) / 2, y = (H - wrapped.lines * size * 1.6) / 2
    message = { size, at: wrapped.cells.map(([line, column]) => [x + (column + .5) * size * advance, y + (line + .5) * size * 1.6]) }
    break
  }

  // The three shares, each with its label on a line of its own
  const longest = Math.max(...sent.flatMap(part => [part.header.length, 12]))
  let shares
  for (let size = Math.min(30, w / (advance * longest)); ; size *= .95) {
    const columns = Math.max(longest, Math.min(32, Math.floor(w / (size * advance))))
    const lines = Math.max(...sent.map(part => 1 + Math.ceil(part.payload.length / columns)))
    const height = (3 * lines + 2) * size * 1.7
    if (height > h && size > 4) continue
    const widest = Math.max(longest, Math.min(columns, Math.max(...sent.map(part => part.payload.length))))
    const x = (W - widest * size * advance) / 2, y = (H - height) / 2
    const at = (part, line, column) => [x + (column + .5) * size * advance, y + (part * (lines + 1) + line + .5) * size * 1.7]
    shares = {
      size, cellWidth: size * advance,
      header: (part, i) => at(part, 0, i),
      payload: (part, i) => at(part, 1 + Math.floor(i / columns), i % columns)
    }
    break
  }

  // The three codes side by side, stacked, or two and one: whichever makes them largest
  const gap = Math.max(12, Math.min(W, H) * .05)
  const row = Math.min((W - 4 * gap) / 3, H - 2 * gap), column = Math.min(W - 2 * gap, (H - 4 * gap) / 3)
  const two = Math.min((W - 3 * gap) / 2, (H - 3 * gap) / 2)
  const side = Math.max(row, column, two), step = side + gap
  const centers = side === two ? [[-.5, -.5], [.5, -.5], [0, .5]] : side === row ? [[-1, 0], [0, 0], [1, 0]] : [[0, -1], [0, 0], [0, 1]]
  layout = {
    message, shares, side,
    spots: centers.map(([x, y]) => [W / 2 + x * step - side / 2, H / 2 + y * step - side / 2]),
    whole: Math.min(W, H) * .76, photo: Math.min(W, H) * .94, modules: code.size
  }
}

// ---- Drawing

/** The characters and their bits: 0 is the message, 1 its shares, 2 their bits, 3 the codes. */
function drawText(parts, q) {
  const { message, shares, spots, side, modules } = layout
  const cut = clamp(q), toBits = clamp(q - 1), fly = clamp(q - 2)
  let inMessage = 0
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  parts.forEach((part, layer) => {
    const color = rgb(mixAll(WHITE, APART[layer], cut))
    const count = part.textBits.length / 8
    const draw = (glyph, i) => {
      let [x, y] = glyph.isHeader ? shares.header(layer, i) : shares.payload(layer, i)
      let size = shares.size, alpha = 1
      if (glyph.isHeader) alpha = .7 * during(cut, .5, 1)
      else {
        const from = message.at[inMessage++]
        x = mix(from[0], x, cut)
        y = mix(from[1], y, cut)
        size = mix(message.size, size, cut)
      }
      alpha *= 1 - during(toBits, .1, .6)
      if (alpha > 0) {
        g.globalAlpha = alpha
        g.fillStyle = color
        const scale = scaleOf(glyph.char)
        g.font = `500 ${size * scale}px ${FONT}`
        g.fillText(glyph.char, x, y)
      }
      if (toBits > 0) drawBits(part, layer, glyph, x, y, count)
    }
    part.header.forEach(draw)
    part.payload.forEach(draw)
  })
  g.globalAlpha = 1
  if (fly > 0) drawRest(parts, during(fly, .35, 1))

  /** One character's bits, four high and two wide for each byte, on the way to their modules. */
  function drawBits(part, layer, glyph, x, y, count) {
    const cell = shares.cellWidth * .84 / 2, wide = 2 * glyph.bytes
    const cellWidth = cell / glyph.bytes, module = side / modules
    const appear = during(toBits, .2, 1)
    for (let i = 0; i < glyph.bytes * 8; i++) {
      const bit = glyph.byte * 8 + i, target = part.textModules[bit]
      const t = smooth(clamp(fly * 1.7 - .7 * (glyph.byte / count)))
      const column = Math.floor(i / 8) * 2 + i % 2, row = Math.floor(i % 8 / 2)
      const fromX = x + (column - wide / 2) * cellWidth, fromY = y + (row - 2) * cell
      const toX = spots[layer][0] + target % modules * module, toY = spots[layer][1] + Math.floor(target / modules) * module
      const lit = mix(part.textBits[bit] ? 1 : .22, part.dark[target], t)
      g.globalAlpha = appear
      g.fillStyle = rgb(APART[layer].map(it => it * lit))
      if (lit > .01) g.fillRect(mix(fromX, toX, t), mix(fromY, toY, t), mix(cellWidth * .86, module + .6, t), mix(cell * .86, module + .6, t))
    }
  }

  /** The modules that hold no letters: markers, error correction and filling. */
  function drawRest(parts, alpha) {
    const module = side / modules
    parts.forEach((part, layer) => {
      part.isText ??= part.textModules.reduce((set, i) => (set[i] = 1, set), new Uint8Array(part.dark.length))
      g.globalAlpha = alpha
      g.fillStyle = rgb(APART[layer])
      part.dark.forEach((dark, i) => {
        if (dark && !part.isText[i]) g.fillRect(spots[layer][0] + i % modules * module, spots[layer][1] + Math.floor(i / modules) * module, module + .6, module + .6)
      })
    })
    g.globalAlpha = 1
  }
}

const small = [0, 1, 2].map(() => document.createElement('canvas'))

/** The three layers with [levels] from 0 to 1 for each module; on top of each other when [apart] is 0. */
function drawLayers(levels, apart) {
  const { spots, side, whole, modules } = layout
  g.imageSmoothingEnabled = false
  g.globalCompositeOperation = 'lighter'
  levels.forEach((level, layer) => {
    const color = mixAll(PURE[layer], APART[layer], during(apart, .3, 1))
    const picture = small[layer]
    if (picture.width !== modules) picture.width = picture.height = modules
    const image = new ImageData(modules, modules)
    for (let i = 0; i < level.length; i++) {
      for (let c = 0; c < 3; c++) image.data[i * 4 + c] = color[c] * level[i]
      image.data[i * 4 + 3] = 255
    }
    picture.getContext('2d').putImageData(image, 0, 0)
    const size = mix(whole, side, apart)
    g.drawImage(picture, mix((W - whole) / 2, spots[layer][0], apart), mix((H - whole) / 2, spots[layer][1], apart), size, size)
  })
  g.globalCompositeOperation = 'source-over'
  g.imageSmoothingEnabled = true
}

/** The stacked code seen flat ([tilt] 0) or as in the photo (1), with exact colors ([worn] 0) or the camera's (1). */
function drawTilted(tilt, worn) {
  const { whole, photo: photoSide, modules } = layout, { clean, seen } = story
  const x = (W - whole) / 2, y = (H - whole) / 2
  const flat = [[x, y], [x + whole, y], [x + whole, y + whole], [x, y + whole]]
  const at = perspective(PHOTO_CORNERS.map(([u, v], i) =>
    mixAll(flat[i], [W / 2 + (u - .5) * photoSide, H / 2 + (v - .5) * photoSide], tilt)))
  const corners = []
  for (let row = 0; row <= modules; row++) for (let column = 0; column <= modules; column++) corners.push(at(column / modules, row / modules))
  g.lineWidth = 1 // covers the hairlines between neighbors
  for (let i = 0; i < modules * modules; i++) {
    const color = [0, 1, 2].map(c => 255 * mix(clean[c][i], seen[c][i], worn))
    if (color[0] + color[1] + color[2] < 1) continue
    const a = i + Math.floor(i / modules), b = a + modules + 1
    g.fillStyle = g.strokeStyle = rgb(color)
    g.beginPath()
    g.moveTo(...corners[a])
    g.lineTo(...corners[a + 1])
    g.lineTo(...corners[b + 1])
    g.lineTo(...corners[b])
    g.closePath()
    g.fill()
    g.stroke()
  }
}

function drawPhoto(alpha) {
  if (alpha <= 0) return
  const side = layout.photo
  g.globalAlpha = alpha
  g.drawImage(photo, (W - side) / 2, (H - side) / 2, side, side)
  g.globalAlpha = 1
}

function drawWrong(alpha) {
  if (alpha <= 0) return
  const { spots, side, modules } = layout, module = side / modules
  g.globalAlpha = alpha
  g.strokeStyle = '#fff'
  g.lineWidth = Math.max(1, module * .16)
  story.wrong.forEach((wrong, layer) => {
    for (const i of wrong) g.strokeRect(spots[layer][0] + i % modules * module, spots[layer][1] + Math.floor(i / modules) * module, module, module)
  })
  g.globalAlpha = 1
}

/** [place] is the number of the step whose text is in the middle; between two steps, one turns into the other. */
function draw(place) {
  g.fillStyle = '#000'
  g.fillRect(0, 0, W, H)
  const { sent, read, clean, seen, found } = story
  const step = Math.min(sections.length - 2, Math.floor(place))
  const t = during(place - step, .15, .85)
  if (step < 3) drawText(sent, step + t)
  else if (step === 3 || !read || step === 4 && t === 0) drawLayers(clean, step === 3 ? 1 - t : 0) // stays there if the scan failed
  else if (step === 4) {
    drawTilted(during(t, 0, .7), during(t, .3, .8))
    drawPhoto(during(t, .65, 1))
  } else if (step === 5) {
    const apart = during(t, .5, .9)
    if (apart === 0) drawTilted(1 - during(t, .15, .5), 1)
    else drawLayers(seen, apart)
    drawPhoto(1 - during(t, 0, .2))
    drawWrong(during(t, .9, 1))
  } else if (step === 6) {
    drawLayers(seen.map((plane, c) => plane.map((it, i) => mix(it, found[c][i], t))), 1)
    drawWrong(1 - during(t, .5, 1))
  } else if (step === 7 && t === 0) drawLayers(found, 1)
  else if (step === 7) drawText(read, 3 - 2 * t)
  else if (step === 8) drawText(read, 1 - t)
  else {
    if (t < .5) drawText(read, 0)
    g.fillStyle = `rgb(0 0 0 / ${during(t, 0, .5)})`
    g.fillRect(0, 0, W, H)
    g.globalAlpha = during(t, .5, 1)
    if (t > .5) drawLayers(clean, 0)
    g.globalAlpha = 1
  }
}

// ---- Scrolling

/** How far the reader is, with a whole number wherever a step's text is in the middle of its space. */
function currentPlace() {
  const stage = canvas.getBoundingClientRect(), beside = stage.left > 0
  const eye = beside ? innerHeight / 2 : (stage.bottom + innerHeight) / 2
  const middles = sections.map(it => { const box = it.getBoundingClientRect(); return (box.top + box.bottom) / 2 })
  // The first and last step rest where the page starts and ends, wherever that leaves their middles
  const limit = document.documentElement.scrollHeight - innerHeight
  middles[0] = Math.max(middles[0], eye - scrollY)
  middles[middles.length - 1] = Math.min(middles.at(-1), eye + limit - scrollY)
  const next = middles.findIndex(it => it > eye)
  if (next === 0) return 0
  if (next < 0) return middles.length - 1
  return next - 1 + (eye - middles[next - 1]) / (middles[next] - middles[next - 1])
}

let waiting = false
function redraw() {
  if (waiting) return
  waiting = true
  requestAnimationFrame(() => {
    waiting = false
    if (!story || !W || !H) return
    const now = currentPlace()
    draw(calm.matches ? Math.round(now) : now)
  })
}

function resize() {
  const scale = Math.min(2, devicePixelRatio || 1)
  W = canvas.clientWidth
  H = canvas.clientHeight
  canvas.width = Math.round(W * scale)
  canvas.height = Math.round(H * scale)
  g.setTransform(scale, 0, 0, scale, 0, 0)
  if (story) place()
  redraw()
}

let typing = 0
field.addEventListener('input', () => {
  clearTimeout(typing)
  typing = setTimeout(() => {
    if (!field.value.trim()) return // keeps the last message
    tell(field.value)
    redraw()
  }, 200)
})
document.getElementById('again').addEventListener('click', event => {
  event.preventDefault()
  scrollTo({ top: 0, behavior: calm.matches ? 'auto' : 'smooth' })
  field.focus({ preventScroll: true })
})
addEventListener('scroll', redraw, { passive: true })
calm.addEventListener('change', redraw)
new ResizeObserver(resize).observe(canvas)

resize()
await Promise.race([document.fonts.load(`500 20px ${FONT}`), new Promise(done => setTimeout(done, 1500))])
tell(field.value.trim() ? field.value : field.defaultValue)
redraw()
