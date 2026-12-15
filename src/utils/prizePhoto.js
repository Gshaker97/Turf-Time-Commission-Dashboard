// ============================================================
// Prize-locker item photos (migration 067).
//
// Per Keaton: "let me upload a photo of the item as well."
//
// THE PHOTO IS A DATA URL STORED WITH THE CONTEST, not a file in a bucket —
// the same shape the site logo already uses, so there is no storage bucket,
// no RLS policy and no SETUP.md step to get wrong. The cost is that every
// photo rides inside the `competitions` row that the Competitions page loads
// for everyone, which is why the budget below is deliberately small.
//
// 128px at JPEG 0.8 lands around 6-10KB. A 15-prize locker is then ~120KB in
// one row, which a page already loading deals can carry. The logo is capped at
// 400KB because there is exactly one of it; a ladder has fifteen.
//
// If crisp, large images are ever wanted, the upgrade is Supabase Storage and
// a URL per tier — `image` would hold a link instead of the bytes and nothing
// else in the engine or the views would change.
// ============================================================

export const PHOTO_PX = 128          // rendered at ~46px inside a ring, 2x for retina
export const PHOTO_MAX_BYTES = 40000 // a data URL longer than this is refused

// Drawn onto the card colour first, so a PNG with a transparent background
// composites to the surface it will sit on rather than turning black.
const BACKDROP = '#23262a'

export function photoError(code) {
  return {
    type: 'That needs to be an image file.',
    read: 'Could not read that image — try a different file.',
    big:  'That image is still too heavy after resizing. Try a simpler or smaller one.',
  }[code] || 'Could not use that image.'
}

// Resize to a square, centre-cropped — a ring is round, so a tall photo must
// not letterbox inside it. Resolves { ok, dataUrl } or { ok: false, error }.
export function fileToPrizePhoto(file) {
  return new Promise((resolve) => {
    if (!file || !/^image\//.test(file.type)) return resolve({ ok: false, error: photoError('type') })
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      URL.revokeObjectURL(url)
      try {
        const side = Math.min(img.width, img.height) || 1
        const sx = (img.width - side) / 2
        const sy = (img.height - side) / 2
        const c = document.createElement('canvas')
        c.width = c.height = PHOTO_PX
        const ctx = c.getContext('2d')
        ctx.fillStyle = BACKDROP
        ctx.fillRect(0, 0, PHOTO_PX, PHOTO_PX)
        ctx.drawImage(img, sx, sy, side, side, 0, 0, PHOTO_PX, PHOTO_PX)
        let out = c.toDataURL('image/jpeg', 0.8)
        // One retry at lower quality before giving up, so a noisy photo that
        // compresses badly is not rejected over a few hundred bytes.
        if (out.length > PHOTO_MAX_BYTES) out = c.toDataURL('image/jpeg', 0.6)
        if (out.length > PHOTO_MAX_BYTES) return resolve({ ok: false, error: photoError('big') })
        resolve({ ok: true, dataUrl: out })
      } catch {
        resolve({ ok: false, error: photoError('read') })
      }
    }
    img.onerror = () => { URL.revokeObjectURL(url); resolve({ ok: false, error: photoError('read') }) }
    img.src = url
  })
}
