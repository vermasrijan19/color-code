// Reads pictures for live.js. Parts are kept between frames: one frame may give the red and green
// layers and the next one the blue. The checksum in every part says which ones belong together.

import './vendor/jsQR.js'
import { combine, parsePart } from './encode.js'
import { scan } from './scan.js'

let checksum = null
let parts = new Map()

function keep(raw) {
  const part = raw === null ? null : parsePart(raw)
  if (!part || part.total !== 3) return
  if (part.checksum !== checksum) { checksum = part.checksum; parts = new Map() }
  parts.set(part.index, raw)
}

onmessage = ({ data: { id, pixels, side, isNew } }) => {
  if (isNew) { checksum = null; parts = new Map() }
  const rgba = new Uint8ClampedArray(pixels)
  const planes = [0, 1, 2].map(c => Uint8ClampedArray.from({ length: side * side }, (_, i) => rgba[i * 4 + c]))
  const result = scan({ side, planes })
  if (result) [result.direct, ...result.raws].forEach(keep)
  postMessage({ id, text: parts.size === 3 ? combine([...parts.values()]) : null })
}
