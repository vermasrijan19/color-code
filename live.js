// The scanner of the last step: reads multi-color codes from the camera or a saved picture.

import { makePlainCode } from './encode.js'

const FRAME_SIDE = 720, PICTURE_SIDE = 1200
const NO_CODE = 'No multi-color code was found in that picture. A sharper or closer one may work.'

const byId = id => document.getElementById(id)
const video = byId('camera'), start = byId('start'), status = byId('status'), scanned = byId('scanned')
const picture = byId('picture')
const frame = document.createElement('canvas'), g = frame.getContext('2d', { willReadFrequently: true })

// A worker, so that the camera's picture stays smooth while a frame is read
let worker = null, lastId = 0
const answers = new Map() // the promises of the frames being read, by number
function read(side, isNew) {
  if (!worker) {
    worker = new Worker('worker.js', { type: 'module' })
    worker.onmessage = ({ data: { id, text } }) => { answers.get(id).resolve(text); answers.delete(id) }
    worker.onerror = event => {
      worker = null
      for (const { reject } of answers.values()) reject(new Error(event.message || 'The scanner did not start'))
      answers.clear()
    }
  }
  const { data } = g.getImageData(0, 0, side, side)
  return new Promise((resolve, reject) => {
    const id = ++lastId
    answers.set(id, { resolve, reject })
    worker.postMessage({ id, pixels: data.buffer, side, isNew }, [data.buffer])
  })
}

/** Draws [source] into the square frame: its middle if [fill], otherwise all of it. */
function capture(source, width, height, side, fill) {
  frame.width = frame.height = side
  g.fillStyle = '#000'
  g.fillRect(0, 0, side, side)
  const scale = fill ? side / Math.min(width, height) : side / Math.max(width, height)
  g.drawImage(source, (side - width * scale) / 2, (side - height * scale) / 2, width * scale, height * scale)
}

function show(message, text = null) {
  status.textContent = message
  scanned.hidden = text === null
  scanned.textContent = text ?? ''
}

// Goes up with every start and stop, so that whatever was under way before knows it is over
let session = 0

function stop() {
  session++
  video.srcObject?.getTracks().forEach(track => track.stop())
  video.srcObject = null
  video.hidden = true
  start.textContent = 'Start the camera'
}

async function startCamera() {
  stop()
  const mine = session
  if (!navigator.mediaDevices?.getUserMedia) return show('This browser does not let pages use the camera. You can scan a picture instead.')
  start.textContent = 'Stop the camera'
  show('Starting the camera…')
  let stream
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } }
    })
  } catch (error) {
    if (mine !== session) return
    stop()
    return show(error.name === 'NotAllowedError' ? 'The camera is blocked. Allow it for this page in the browser’s settings, or scan a picture.'
      : error.name === 'NotFoundError' ? 'No camera was found. You can scan a picture instead.'
      : 'The camera could not be started. Another app may be using it.')
  }
  if (mine !== session) return stream.getTracks().forEach(track => track.stop())
  video.srcObject = stream
  video.hidden = false
  try {
    await video.play()
    if (mine !== session) return
    show('Point the camera at a multi-color code, so that it fills most of the view.')
    for (let isNew = true; mine === session; isNew = false) {
      await new Promise(requestAnimationFrame)
      if (mine !== session) return
      if (!video.videoWidth) continue
      capture(video, video.videoWidth, video.videoHeight, FRAME_SIDE, true)
      const text = await read(FRAME_SIDE, isNew)
      if (mine !== session) return
      if (text === null) continue
      stop()
      return show('Scanned:', text)
    }
  } catch (error) {
    if (mine !== session) return
    stop()
    show('The scanner stopped working. Reload the page to try again.')
    console.error(error)
  }
}

start.addEventListener('click', () => {
  if (video.srcObject || start.textContent.startsWith('Stop')) { stop(); show('') } else startCamera()
})

byId('choose').addEventListener('click', () => picture.click())
picture.addEventListener('change', async () => {
  const file = picture.files[0]
  picture.value = '' // so that the same picture can be chosen again
  if (!file) return
  stop()
  const mine = session
  show('Reading the picture…')
  let image
  try {
    image = await createImageBitmap(file)
  } catch {
    if (mine === session) show('This file could not be opened as a picture.')
    return
  }
  try {
    let text = null
    for (const side of [PICTURE_SIDE, FRAME_SIDE]) {
      if (mine !== session) return
      capture(image, image.width, image.height, side, false)
      if ((text = await read(side, true)) !== null) break
    }
    if (mine === session) text === null ? show(NO_CODE) : show('Scanned:', text)
  } catch (error) {
    if (mine === session) show('The scanner stopped working. Reload the page to try again.')
    console.error(error)
  }
})

// The camera must not stay on where nobody sees it
new IntersectionObserver(([entry]) => {
  if (!entry.isIntersecting && start.textContent.startsWith('Stop')) { stop(); show('') }
}).observe(byId('scan'))
document.addEventListener('visibilitychange', () => {
  if (document.hidden && video.srcObject) { stop(); show('') }
})

const code = makePlainCode(location.origin + location.pathname + '#scan')
const link = byId('link')
if (code) {
  link.width = link.height = code.size + 8
  const context = link.getContext('2d')
  context.fillStyle = '#fff'
  context.fillRect(0, 0, link.width, link.height)
  context.fillStyle = '#000'
  code.dark.forEach((dark, i) => { if (dark) context.fillRect(4 + i % code.size, 4 + Math.floor(i / code.size), 1, 1) })
}
