// The journal's encryption with what every device has: Web Crypto, plus scrypt, which Web Crypto lacks.
// Same format as before, when Node.js did this: scrypt N=131072 r=8 p=1, then AES-256-GCM.
const bytes = s => Uint8Array.from(atob(s), c => c.charCodeAt(0))
function encode(b) {
  let s = ''
  for (let i = 0; i < b.length; i += 32768) s += String.fromCharCode(...b.subarray(i, i + 32768))
  return btoa(s)
}
const utf8 = s => new TextEncoder().encode(s)

async function pbkdf2(password, salt, length) {
  const key = await crypto.subtle.importKey('raw', password, 'PBKDF2', false, ['deriveBits'])
  return new Uint8Array(await crypto.subtle.deriveBits({name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 1}, key, length * 8))
}

// scrypt with p = 1, RFC 7914. It pauses now and then so the app stays responsive.
async function scrypt(password, salt, N, r, length) {
  const size = 32 * r, block = await pbkdf2(password, salt, size * 4), view = new DataView(block.buffer)
  let x = new Uint32Array(size), y = new Uint32Array(size)
  const v = new Uint32Array(N * size), s = new Uint32Array(16)
  for (let i = 0; i < size; i++) x[i] = view.getUint32(i * 4, true)
  // Salsa20/8 over the 2r blocks of x into y, even blocks first.
  const mix = () => {
    s.set(x.subarray(size - 16))
    for (let n = 0; n < 2 * r; n++) {
      const at = n * 16, to = ((n >> 1) + (n & 1) * r) * 16
      const j0 = s[0] ^ x[at], j1 = s[1] ^ x[at + 1], j2 = s[2] ^ x[at + 2], j3 = s[3] ^ x[at + 3]
      const j4 = s[4] ^ x[at + 4], j5 = s[5] ^ x[at + 5], j6 = s[6] ^ x[at + 6], j7 = s[7] ^ x[at + 7]
      const j8 = s[8] ^ x[at + 8], j9 = s[9] ^ x[at + 9], j10 = s[10] ^ x[at + 10], j11 = s[11] ^ x[at + 11]
      const j12 = s[12] ^ x[at + 12], j13 = s[13] ^ x[at + 13], j14 = s[14] ^ x[at + 14], j15 = s[15] ^ x[at + 15]
      let a0 = j0, a1 = j1, a2 = j2, a3 = j3, a4 = j4, a5 = j5, a6 = j6, a7 = j7
      let a8 = j8, a9 = j9, a10 = j10, a11 = j11, a12 = j12, a13 = j13, a14 = j14, a15 = j15, t = 0
      for (let i = 0; i < 4; i++) {
        t = a0 + a12 | 0; a4 ^= t << 7 | t >>> 25; t = a4 + a0 | 0; a8 ^= t << 9 | t >>> 23
        t = a8 + a4 | 0; a12 ^= t << 13 | t >>> 19; t = a12 + a8 | 0; a0 ^= t << 18 | t >>> 14
        t = a5 + a1 | 0; a9 ^= t << 7 | t >>> 25; t = a9 + a5 | 0; a13 ^= t << 9 | t >>> 23
        t = a13 + a9 | 0; a1 ^= t << 13 | t >>> 19; t = a1 + a13 | 0; a5 ^= t << 18 | t >>> 14
        t = a10 + a6 | 0; a14 ^= t << 7 | t >>> 25; t = a14 + a10 | 0; a2 ^= t << 9 | t >>> 23
        t = a2 + a14 | 0; a6 ^= t << 13 | t >>> 19; t = a6 + a2 | 0; a10 ^= t << 18 | t >>> 14
        t = a15 + a11 | 0; a3 ^= t << 7 | t >>> 25; t = a3 + a15 | 0; a7 ^= t << 9 | t >>> 23
        t = a7 + a3 | 0; a11 ^= t << 13 | t >>> 19; t = a11 + a7 | 0; a15 ^= t << 18 | t >>> 14
        t = a0 + a3 | 0; a1 ^= t << 7 | t >>> 25; t = a1 + a0 | 0; a2 ^= t << 9 | t >>> 23
        t = a2 + a1 | 0; a3 ^= t << 13 | t >>> 19; t = a3 + a2 | 0; a0 ^= t << 18 | t >>> 14
        t = a5 + a4 | 0; a6 ^= t << 7 | t >>> 25; t = a6 + a5 | 0; a7 ^= t << 9 | t >>> 23
        t = a7 + a6 | 0; a4 ^= t << 13 | t >>> 19; t = a4 + a7 | 0; a5 ^= t << 18 | t >>> 14
        t = a10 + a9 | 0; a11 ^= t << 7 | t >>> 25; t = a11 + a10 | 0; a8 ^= t << 9 | t >>> 23
        t = a8 + a11 | 0; a9 ^= t << 13 | t >>> 19; t = a9 + a8 | 0; a10 ^= t << 18 | t >>> 14
        t = a15 + a14 | 0; a12 ^= t << 7 | t >>> 25; t = a12 + a15 | 0; a13 ^= t << 9 | t >>> 23
        t = a13 + a12 | 0; a14 ^= t << 13 | t >>> 19; t = a14 + a13 | 0; a15 ^= t << 18 | t >>> 14
      }
      y[to] = s[0] = a0 + j0; y[to + 1] = s[1] = a1 + j1; y[to + 2] = s[2] = a2 + j2; y[to + 3] = s[3] = a3 + j3
      y[to + 4] = s[4] = a4 + j4; y[to + 5] = s[5] = a5 + j5; y[to + 6] = s[6] = a6 + j6; y[to + 7] = s[7] = a7 + j7
      y[to + 8] = s[8] = a8 + j8; y[to + 9] = s[9] = a9 + j9; y[to + 10] = s[10] = a10 + j10; y[to + 11] = s[11] = a11 + j11
      y[to + 12] = s[12] = a12 + j12; y[to + 13] = s[13] = a13 + j13; y[to + 14] = s[14] = a14 + j14; y[to + 15] = s[15] = a15 + j15
    }
    ;[x, y] = [y, x]
  }
  let last = Date.now()
  const breathe = async () => { if (Date.now() - last > 40) { await new Promise(r => setTimeout(r)); last = Date.now() } }
  for (let i = 0; i < N; i++) {
    v.set(x, i * size)
    mix()
    if (i % 512 === 0) await breathe()
  }
  for (let i = 0; i < N; i++) {
    const from = (x[size - 16] & N - 1) * size
    for (let k = 0; k < size; k++) x[k] ^= v[from + k]
    mix()
    if (i % 512 === 0) await breathe()
  }
  for (let i = 0; i < size; i++) view.setUint32(i * 4, x[i], true)
  return pbkdf2(password, block, length)
}

async function pinKey(pin, salt) {
  const raw = await scrypt(utf8(pin), salt, 131072, 8, 32)
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt'])
}
async function seal(key, salt, entries) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const out = new Uint8Array(await crypto.subtle.encrypt({name: 'AES-GCM', iv}, key, utf8(JSON.stringify(entries))))
  return JSON.stringify({version: 1, salt: encode(salt), iv: encode(iv), tag: encode(out.subarray(-16)), data: encode(out.subarray(0, -16))})
}
async function unseal(key, text) {
  const record = JSON.parse(text), data = bytes(record.data), tag = bytes(record.tag), all = new Uint8Array(data.length + tag.length)
  if (tag.length !== 16) throw Error('Damaged file')
  all.set(data)
  all.set(tag, data.length)
  return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name: 'AES-GCM', iv: bytes(record.iv)}, key, all)))
}

// The encrypted diary. While it is open, `box` holds the entries and the key; locking lets go of both.
class Journal extends VaultFile {
  box = null
  get open() { return !!this.box }
  get entries() { return this.box?.data ?? null }
  lock() { this.box = null }
  boxed(key, salt, data, seen) {
    return {key, salt, data, base: copy(data), seen, merge: mergeEntries, encode: d => seal(key, salt, d), decode: t => unseal(key, t)}
  }
  async read(pin) {
    const text = await super.read()
    if (pin === undefined) return text
    const salt = bytes(JSON.parse(text).salt), key = await pinKey(pin, salt)
    return this.boxed(key, salt, await unseal(key, text), text)
  }
  unlock(pin) {
    return this.run(async () => {
      try { this.box = await this.read(pin) } catch { this.box = null; return false }
      await this.backup(this.box.seen)
      this.opened?.()
      return true
    })
  }
  create(pin) {
    return this.run(async () => {
      try {
        if (this.exists()) return false
        const salt = crypto.getRandomValues(new Uint8Array(16)), box = this.boxed(await pinKey(pin, salt), salt, {}, null)
        const text = await box.encode({})
        await this.replace(null, text)
        box.seen = text
        this.box = box
        this.opened?.()
        return true
      } catch { this.box = null; return false }
    })
  }
  // The job keeps its own hold on the box, so locking right after a save does not lose it.
  save() {
    const box = this.box
    return this.run(async () => {
      if (!box) return false
      try { if (await settle(this, box)) this.changed?.(); return true } catch { return false }
    })
  }
  refresh() { return this.box && this.exists() ? this.save() : this.queue }
  changePin(current, next) {
    return this.run(async () => {
      let old
      try { old = await this.read(current) } catch { return 'Wrong current PIN, or the journal file is unreadable.' }
      try {
        const salt = crypto.getRandomValues(new Uint8Array(16)), text = await seal(await pinKey(next, salt), salt, old.data)
        if (!await this.replace(old.seen, text)) throw Error('Changed')
        await this.backup(text)
      } catch { return 'PIN unchanged. Check file access or outside edits.' }
    })
  }
}
