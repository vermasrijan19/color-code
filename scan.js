// A simulated camera, and the way back from its picture to the text. The colors are told apart as
// in shared/src@jvmAndAndroid/ColorSeparation.kt; jsQR finds and reads the codes.

import { combine } from './encode.js'

const PHOTO_SIDE = 720

/** Where the code's corners are in the photo, from 0 to 1: top left, top right, bottom right, bottom left. */
export const PHOTO_CORNERS = [[.19, .13], [.87, .2], [.8, .87], [.12, .79]]

/** The perspective that takes the unit square to four corners, as `(u, v) => [x, y]`. */
export function perspective([[x0, y0], [x1, y1], [x2, y2], [x3, y3]]) {
  const [a, b, c, d, e, f, g, h] = coefficients(x0, y0, x1, y1, x2, y2, x3, y3)
  return (u, v) => { const w = g * u + h * v + 1; return [(a * u + b * v + c) / w, (d * u + e * v + f) / w] }
}

function coefficients(x0, y0, x1, y1, x2, y2, x3, y3) {
  const dx1 = x1 - x2, dx2 = x3 - x2, dx3 = x0 - x1 + x2 - x3
  const dy1 = y1 - y2, dy2 = y3 - y2, dy3 = y0 - y1 + y2 - y3
  const det = dx1 * dy2 - dx2 * dy1
  const g = (dx3 * dy2 - dx2 * dy3) / det, h = (dx1 * dy3 - dx3 * dy1) / det
  return [x1 - x0 + g * x1, x3 - x0 + h * x3, x0, y1 - y0 + g * y1, y3 - y0 + h * y3, y0, g, h]
}

function inversePerspective(corners) {
  const [a, b, c, d, e, f, g, h] = coefficients(...corners.flat())
  const A = e - f * h, B = c * h - b, C = b * f - c * e, D = f * g - d, E = a - c * g, F = c * d - a * f
  const G = d * h - e * g, H = b * g - a * h, I = a * e - b * d
  return (x, y) => { const w = G * x + H * y + I; return [(A * x + B * y + C) / w, (D * x + E * y + F) / w] }
}

// How much of the display's red, green and blue each of the camera's channels picks up
const MIX = [[.74, .3, .06], [.3, .58, .26], [.07, .36, .62]]

/** A photo of the code as `{side, planes}`, each plane 0 to 255. [strain] 1 is a poor phone, 0 a perfect one. */
export function photograph(code, strain, seed) {
  const side = PHOTO_SIDE, { size, layers } = code
  const toCode = inversePerspective(PHOTO_CORNERS)
  const lit = [0, 1, 2].map(() => new Float32Array(side * side))
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
    for (const [dx, dy] of [[.25, .25], [.75, .25], [.25, .75], [.75, .75]]) {
      const [u, v] = toCode((x + dx) / side, (y + dy) / side)
      if (u < 0 || v < 0 || u >= 1 || v >= 1) continue
      const at = Math.floor(v * size) * size + Math.floor(u * size)
      for (let i = 0; i < 3; i++) if (layers[i].dark[at]) lit[i][y * side + x] += .25
    }
  }
  const spread = .3 * strain * .67 * side / size // in pixels, so that it grows with the modules
  for (const plane of lit) for (let i = 0; i < 2; i++) blur(plane, side, spread)

  let state = seed
  const random = () => { // mulberry32: the same picture every time
    state = state + 0x6d2b79f5 | 0
    let t = Math.imul(state ^ state >>> 15, 1 | state)
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t
    return ((t ^ t >>> 14) >>> 0) / 4294967296
  }
  const planes = MIX.map((row, channel) => {
    const own = row.map((value, i) => i === channel ? 1 + (value - 1) * strain : value * strain)
    const plane = new Uint8ClampedArray(side * side)
    for (let i = 0; i < plane.length; i++) {
      const light = own[0] * lit[0][i] + own[1] * lit[1][i] + own[2] * lit[2][i]
      const x = i % side / side - .5, y = Math.floor(i / side) / side - .5
      const falloff = 1 - .5 * strain * (x * x + y * y) - .12 * strain * (x + y)
      const noise = (random() + random() + random() - 1.5) * .16 * strain * Math.sqrt(light + .15)
      plane[i] = 255 * (.06 * strain + .84 * light * falloff + noise)
    }
    return plane
  })
  return { side, planes }
}

/** A box blur [radius] pixels to each side, across and down. */
function blur(plane, side, radius) {
  const whole = Math.floor(radius), part = radius - whole, total = 2 * radius + 1
  const line = new Float32Array(side)
  for (const [along, across] of [[1, side], [side, 1]]) for (let a = 0; a < side; a++) {
    for (let b = 0; b < side; b++) line[b] = plane[a * across + b * along]
    const at = b => line[b < 0 ? 0 : b >= side ? side - 1 : b]
    let sum = 0
    for (let b = -whole; b <= whole; b++) sum += at(b)
    for (let b = 0; b < side; b++) {
      plane[a * across + b * along] = (sum + part * (at(b - whole - 1) + at(b + whole + 1))) / total
      sum += at(b + whole + 1) - at(b - whole)
    }
  }
}

/** Reads one plane that is lit on black, as `{text, location, version}` or null. */
function readPlane(plane, side) {
  const rgba = new Uint8ClampedArray(side * side * 4)
  for (let i = 0; i < plane.length; i++) {
    rgba[i * 4] = rgba[i * 4 + 1] = rgba[i * 4 + 2] = 255 - plane[i]
    rgba[i * 4 + 3] = 255
  }
  const found = globalThis.jsQR(rgba, side, side, { inversionAttempts: 'dontInvert' })
  return found && {
    text: new TextDecoder().decode(Uint8Array.from(found.binaryData)), location: found.location, version: found.version
  }
}

/** Brightness of red, green and blue in the middle of each module. */
function sample({ side, planes }, { corners, size }) {
  const toPhoto = perspective(corners)
  const seen = planes.map(() => new Float32Array(size * size))
  for (let i = 0; i < size * size; i++) {
    const [x, y] = toPhoto((i % size + .5) / size, (Math.floor(i / size) + .5) / size).map(Math.floor)
    for (let channel = 0; channel < 3; channel++) {
      let sum = 0
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) sum += planes[channel][(y + dy) * side + x + dx] || 0
      seen[channel][i] = sum / 9
    }
  }
  return seen
}

// What a module's look is made of: its own color, the red, green and blue lit in its neighbors,
// and its place, as the light can fall off across the code
const COLORS = 8, FEATURES = COLORS + 3 + 2, ROUNDS = 6

/** Lit or not in each layer by a plain threshold, halfway between the average light and dark. */
function guessByBrightness(seen) {
  const colors = new Uint8Array(seen[0].length)
  seen.forEach((plane, layer) => {
    let threshold = plane.reduce((a, b) => a + b) / plane.length
    for (let round = 0; round < 8; round++) {
      let light = 0, lights = 0, dark = 0
      for (const value of plane) if (value > threshold) { light += value; lights++ } else dark += value
      if (lights && lights < plane.length) threshold = (light / lights + dark / (plane.length - lights)) / 2
    }
    plane.forEach((value, i) => { if (value > threshold) colors[i] |= 1 << layer })
  })
  return colors
}

/** Learns from the whole code how colors were mixed, and uses it to guess each module better. */
function separate(seen, size, firstGuess) {
  const colors = firstGuess.slice(), count = colors.length
  for (let round = 0; round < ROUNDS; round++) {
    const features = describe(colors, size)
    const system = Array.from({ length: FEATURES }, () => new Float64Array(FEATURES + 3))
    for (let i = 0; i < count; i++) {
      const row = features[i]
      row[colors[i]] = 1
      for (let a = 0; a < FEATURES; a++) if (row[a]) {
        for (let b = 0; b < FEATURES; b++) system[a][b] += row[a] * row[b]
        for (let channel = 0; channel < 3; channel++) system[a][FEATURES + channel] += row[a] * seen[channel][i]
      }
      row[colors[i]] = 0
    }
    const model = solve(system)
    if (!model) return colors

    // What each module shows by itself, without its neighbors and its place
    const own = features.map((row, i) => seen.map((plane, channel) => {
      let value = plane[i]
      for (let a = COLORS; a < FEATURES; a++) value -= row[a] * model[a][channel]
      return value
    }))
    // The inverse covariance of the errors: noisy channels count for less
    const spread = Array.from({ length: 3 }, (_, a) => Float64Array.from({ length: 6 }, (_, b) => b % 3 === a ? 1 : 0))
    own.forEach((value, i) => {
      const error = value.map((it, channel) => it - model[colors[i]][channel])
      for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) spread[a][b] += error[a] * error[b] / count
    })
    const weights = solve(spread)
    if (!weights) return colors

    let changed = false
    own.forEach((value, i) => {
      let best = 0, least = Infinity
      for (let color = 0; color < COLORS; color++) {
        const error = value.map((it, channel) => it - model[color][channel])
        let distance = 0
        for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) distance += weights[a][b] * error[a] * error[b]
        if (distance < least) { least = distance; best = color }
      }
      if (colors[i] !== best) { colors[i] = best; changed = true }
    })
    if (!changed) break
  }
  return colors
}

function describe(colors, size) {
  return Array.from(colors, (_, i) => {
    const x = i % size, y = Math.floor(i / size), row = new Float64Array(FEATURES)
    const add = color => { for (let layer = 0; layer < 3; layer++) row[COLORS + layer] += color >> layer & 1 }
    if (x) add(colors[i - 1])
    if (x < size - 1) add(colors[i + 1])
    if (y) add(colors[i - size])
    if (y < size - 1) add(colors[i + size])
    row[COLORS + 3] = x / size - .5
    row[COLORS + 4] = y / size - .5
    return row
  })
}

/** Gauss-Jordan elimination of a matrix with the right-hand sides next to it; null if there is no one answer. */
function solve(rows) {
  const n = rows.length
  for (let column = 0; column < n; column++) {
    let pivot = column
    for (let row = column + 1; row < n; row++) if (Math.abs(rows[row][column]) > Math.abs(rows[pivot][column])) pivot = row
    if (Math.abs(rows[pivot][column]) < 1e-9) return null
    ;[rows[column], rows[pivot]] = [rows[pivot], rows[column]]
    const scale = rows[column][column]
    for (let k = column; k < rows[column].length; k++) rows[column][k] /= scale
    for (let row = 0; row < n; row++) if (row !== column && rows[row][column]) {
      const factor = rows[row][column]
      for (let k = column; k < rows[row].length; k++) rows[row][k] -= factor * rows[column][k]
    }
  }
  return rows.map(row => row.slice(n))
}

/** One layer of [colors] as a clean picture for the QR reader. */
function cleanPlane(colors, layer, size) {
  const scale = 4, side = (size + 8) * scale, plane = new Uint8ClampedArray(side * side)
  for (let y = 0; y < size * scale; y++) for (let x = 0; x < size * scale; x++) {
    if (colors[Math.floor(y / scale) * size + Math.floor(x / scale)] >> layer & 1) plane[(y + 4 * scale) * side + x + 4 * scale] = 255
  }
  return { plane, side }
}

/** Where the code is, from the first layer that can be read as it is. At half size first: faster, and less noisy. */
function locate({ side, planes }) {
  for (const scale of [2, 1]) for (const channel of [1, 0, 2]) {
    const found = readPlane(scale === 1 ? planes[channel] : halved(planes[channel], side), side / scale)
    if (!found) continue
    const corners = ['topLeftCorner', 'topRightCorner', 'bottomRightCorner', 'bottomLeftCorner']
      .map(name => [found.location[name].x * scale, found.location[name].y * scale])
    return { corners, size: found.version * 4 + 17, text: found.text }
  }
  return null
}

function halved(plane, side) {
  const half = side / 2, out = new Uint8ClampedArray(half * half)
  for (let y = 0; y < half; y++) for (let x = 0; x < half; x++) {
    const at = 2 * y * side + 2 * x
    out[y * half + x] = (plane[at] + plane[at + 1] + plane[at + side] + plane[at + side + 1]) / 4
  }
  return out
}

/** Everything seen on the way from a photo back to the text, or null if no code was found in it. */
export function scan(photo) {
  const found = locate(photo)
  if (!found) return null
  const { size } = found
  const seen = sample(photo, found)
  const guess = guessByBrightness(seen)
  const colors = separate(seen, size, guess)
  const raws = [0, 1, 2].map(layer => {
    const { plane, side } = cleanPlane(colors, layer, size)
    return readPlane(plane, side)?.text ?? null
  })
  return { photo, seen, guess, colors, raws, direct: found.text, text: combine(raws) }
}

/** Films the code until a frame can be read, as the app does; each frame is a little steadier. */
export function filmAndScan(code) {
  for (let frame = 0; frame < 6; frame++) {
    const result = scan(photograph(code, 1 - frame * .15, 7 + frame))
    if (result?.text != null && result.seen[0].length === code.size ** 2) return { ...result, frame }
  }
  return null
}

/** How many squares, over all three layers, differ from the code that was photographed. */
export function countWrong(colors, code) {
  let wrong = 0
  for (let i = 0; i < colors.length; i++) for (let layer = 0; layer < 3; layer++) {
    if ((colors[i] >> layer & 1) !== code.layers[layer].dark[i]) wrong++
  }
  return wrong
}
