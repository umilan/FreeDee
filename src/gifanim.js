// Animated GIFs as textures (Material → Texture tile / Replace texture, or a .gif dropped as an image plate): the
// GIF is decoded here (a browser shows only its first frame on a 3D surface) into frames on a canvas texture. The
// frames play only while walking or flying; the 3D view (edit) shows the first frame, so modelling isn't distracted.
// Every texture sharing the GIF's picture (copies made for other materials, decals) is registered and updated.
import * as THREE from 'three';

const MAX_SIDE = 2048;          // the texture's longer side at most (bigger GIFs are scaled down)
const MAX_BYTES = 256 * 2 ** 20; // frames kept at most (RGBA) — a longer GIF stops at that frame
const anims = new Set();         // the playing GIFs
const bySource = new WeakMap();  // texture.source → its GIF

/** Is this a GIF with more than one frame? (a quick look at the bytes) */
export function isAnimatedGif(buffer) {
  try { const g = parseGif(new Uint8Array(buffer), 2); return g.frames.length > 1; } catch { return false; }
}

/**
 * A canvas texture playing the GIF (null when it isn't an animated GIF or can't be read). The texture starts on
 * frame 1; tickGifs() plays it.
 */
export async function gifTexture(buffer, name = 'animation.gif') {
  const got = (await browserFrames(buffer)) || (await ownFrames(buffer));
  if (!got || got.frames.length < 2) { got?.frames.forEach((f) => f.bmp.close?.()); return null; }
  const { width, height, frames } = got;
  const k = Math.min(1, MAX_SIDE / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * k)); canvas.height = Math.max(1, Math.round(height * k));
  const ctx = canvas.getContext('2d');
  const tex = new THREE.CanvasTexture(canvas);
  tex.name = name; tex.colorSpace = THREE.SRGBColorSpace;
  const anim = { canvas, ctx, frames, i: -1, t: 0, texs: new Set([tex]), source: tex.source };
  draw(anim, 0);
  anims.add(anim); bySource.set(tex.source, anim);
  return tex;
}

/** The frames by the browser's own decoder (ImageDecoder, where there is one): { width, height, frames } or null. */
async function browserFrames(buffer) {
  if (typeof ImageDecoder === 'undefined') return null;
  let dec = null;
  try {
    if (!(await ImageDecoder.isTypeSupported('image/gif'))) return null;
    dec = new ImageDecoder({ data: buffer, type: 'image/gif' });
    await dec.tracks.ready; await dec.completed;
    const n = dec.tracks.selectedTrack?.frameCount || 0, frames = [];
    let width = 0, height = 0, bytes = 0;
    for (let i = 0; i < n && bytes < MAX_BYTES; i++) {
      const { image } = await dec.decode({ frameIndex: i });
      width = image.displayWidth; height = image.displayHeight; bytes += width * height * 4;
      const d = (image.duration || 0) / 1000;
      frames.push({ bmp: await createImageBitmap(image), delay: d < 20 ? 100 : d });
      image.close();
    }
    return frames.length ? { width, height, frames } : null;
  } catch (e) { console.warn('gif (browser):', e); return null; } finally { dec?.close(); }
}

/** The frames by our own decoder (parseGif below) — browsers without ImageDecoder. */
async function ownFrames(buffer) {
  let g;
  try { g = parseGif(new Uint8Array(buffer)); } catch (e) { console.warn('gif:', e); return null; }
  const frames = [];
  for (const f of g.frames) frames.push({ bmp: await createImageBitmap(new ImageData(f.rgba, g.width, g.height)), delay: f.delay });
  return { width: g.width, height: g.height, frames };
}

/** A copy of a GIF texture (texture.clone(), a cloned material's map): it plays too. Other textures: nothing. */
export function adoptGifClone(tex) {
  const a = tex && bySource.get(tex.source);
  if (a) a.texs.add(tex);
  return !!a;
}

/** Is this texture a playing GIF? */
export const isGifTexture = (tex) => !!(tex && bySource.get(tex.source));

/**
 * Every frame (viewer.onUpdate): while walking / flying the GIFs play at their own speed; otherwise they rest on
 * their first frame. Returns true when a picture changed (the view should render).
 */
export function tickGifs(dt, playing) {
  let changed = false;
  for (const a of anims) {
    if (!playing) { if (a.i !== 0) { draw(a, 0); a.t = 0; changed = true; } continue; }
    a.t += dt * 1000;
    let i = a.i;
    while (a.t >= a.frames[i].delay) { a.t -= a.frames[i].delay; i = (i + 1) % a.frames.length; }
    if (i !== a.i) { draw(a, i); changed = true; }
  }
  return changed;
}

/** Show frame i on the canvas and upload it to every texture that uses it. */
function draw(a, i) {
  a.i = i;
  a.ctx.clearRect(0, 0, a.canvas.width, a.canvas.height);
  a.ctx.drawImage(a.frames[i].bmp, 0, 0, a.canvas.width, a.canvas.height);
  for (const t of a.texs) t.needsUpdate = true;
}

/**
 * Decode a GIF (87a / 89a) into whole frames (RGBA, the GIF's own size) with their delays in ms — transparency,
 * interlacing and the frames' disposal (keep · clear · restore) worked in. maxFrames: stop early (a quick look).
 */
function parseGif(b, maxFrames = Infinity) {
  if (b[0] !== 0x47 || b[1] !== 0x49 || b[2] !== 0x46) throw new Error('not a GIF');
  const W = b[6] | (b[7] << 8), H = b[8] | (b[9] << 8), pk = b[10];
  let p = 13, gct = null;
  if (pk & 0x80) { const n = 2 << (pk & 7); gct = b.subarray(p, p + 3 * n); p += 3 * n; }
  const frames = [], canvas = new Uint8ClampedArray(W * H * 4);
  let delay = 100, disposal = 0, trans = -1, bytes = 0;
  const subBlocks = () => { // the data sub-blocks from p, joined
    const parts = []; let len = 0;
    for (let n = b[p++]; n; n = b[p++]) { parts.push(b.subarray(p, p + n)); len += n; p += n; }
    const out = new Uint8Array(len); let o = 0;
    for (const x of parts) { out.set(x, o); o += x.length; }
    return out;
  };
  while (p < b.length && frames.length < maxFrames) {
    const t = b[p++];
    if (t === 0x3b) break; // trailer
    if (t === 0x21) { // extension
      const label = b[p++];
      if (label === 0xf9) {
        const q = b[p + 1];
        disposal = (q >> 2) & 7; trans = q & 1 ? b[p + 4] : -1;
        const d = (b[p + 2] | (b[p + 3] << 8)) * 10;
        delay = d < 20 ? 100 : d; // (0 or 10 ms: browsers play those at 100 ms)
      }
      subBlocks();
      continue;
    }
    if (t !== 0x2c) break; // (garbage: stop with what we have)
    const fx = b[p] | (b[p + 1] << 8), fy = b[p + 2] | (b[p + 3] << 8), fw = b[p + 4] | (b[p + 5] << 8), fh = b[p + 6] | (b[p + 7] << 8), fp = b[p + 8];
    p += 9;
    let ct = gct;
    if (fp & 0x80) { const n = 2 << (fp & 7); ct = b.subarray(p, p + 3 * n); p += 3 * n; }
    const minCode = b[p++], idx = lzw(subBlocks(), minCode, fw * fh);
    const before = disposal === 3 ? canvas.slice() : null;
    // rows (interlaced: 0, 8, 16… then 4, 12… then 2, 6… then 1, 3…)
    const rows = [];
    if (fp & 0x40) for (const [s, st] of [[0, 8], [4, 8], [2, 4], [1, 2]]) for (let y = s; y < fh; y += st) rows.push(y);
    else for (let y = 0; y < fh; y++) rows.push(y);
    if (ct) rows.forEach((y, r) => {
      const cy = fy + y;
      if (cy >= H) return;
      for (let x = 0; x < fw; x++) {
        const c = idx[r * fw + x], cx = fx + x;
        if (c === trans || cx >= W || c === undefined) continue;
        const o = (cy * W + cx) * 4;
        canvas[o] = ct[3 * c]; canvas[o + 1] = ct[3 * c + 1]; canvas[o + 2] = ct[3 * c + 2]; canvas[o + 3] = 255;
      }
    });
    frames.push({ rgba: canvas.slice(), delay });
    bytes += canvas.length;
    if (disposal === 2) for (let y = fy; y < Math.min(H, fy + fh); y++) canvas.fill(0, (y * W + fx) * 4, (y * W + Math.min(W, fx + fw)) * 4);
    else if (before) canvas.set(before);
    delay = 100; disposal = 0; trans = -1;
    if (bytes >= MAX_BYTES) break;
  }
  return { width: W, height: H, frames };
}

/** GIF's LZW: the colour indices of one frame (n of them). */
function lzw(data, minCode, n) {
  const out = new Uint8Array(n), clear = 1 << minCode, eoi = clear + 1;
  const prefix = new Int16Array(4096), suffix = new Uint8Array(4096), stack = new Uint8Array(4097);
  let size = minCode + 1, mask = (1 << size) - 1, next = eoi + 1, old = -1, first = 0, o = 0, bits = 0, acc = 0, i = 0;
  for (let c = 0; c < clear; c++) { prefix[c] = -1; suffix[c] = c; }
  while (o < n) {
    while (bits < size) { if (i >= data.length) return out; acc |= data[i++] << bits; bits += 8; }
    let code = acc & mask; acc >>>= size; bits -= size;
    if (code === clear) { size = minCode + 1; mask = (1 << size) - 1; next = eoi + 1; old = -1; continue; }
    if (code === eoi) break;
    if (old < 0) { out[o++] = suffix[code]; old = code; first = code; continue; }
    const inCode = code;
    let sp = 0;
    if (code >= next) { stack[sp++] = first; code = old; }
    while (code >= clear) { stack[sp++] = suffix[code]; code = prefix[code]; }
    first = suffix[code]; stack[sp++] = first;
    while (sp && o < n) out[o++] = stack[--sp];
    if (next < 4096) { prefix[next] = old; suffix[next] = first; next++; if (next > mask && size < 12) { size++; mask = (1 << size) - 1; } }
    old = inCode;
  }
  return out;
}
