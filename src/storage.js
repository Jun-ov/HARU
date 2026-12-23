// Records as files in the vault, read and written only through Obsidian's Vault API, so they work the same on
// computers and phones. Another device may change a file through sync at any time, so every save first looks at what is
// in the file now and combines it with what changed here.

// Same content, whatever order the keys are in.
function same(a, b) {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false
  const keys = o => Object.keys(o).filter(k => o[k] !== undefined), list = keys(a)
  return list.length === keys(b).length && list.every(k => same(a[k], b[k]))
}
const copy = v => v === undefined ? v : JSON.parse(JSON.stringify(v))

// `base` is what both sides last agreed on. A side that did not change gives way; `both` settles the rest.
const merge = (base, mine, theirs, both = mine => mine) =>
  same(mine, theirs) || same(mine, base) ? theirs : same(theirs, base) ? mine : both(mine, theirs, base)

function mergeKeys(base, mine, theirs, both) {
  const out = {}
  for (const k of new Set([...Object.keys(theirs), ...Object.keys(mine)])) {
    const v = merge(base?.[k], mine[k], theirs[k], (m, t, b) => m === undefined ? t : t === undefined ? m : both ? both(m, t, b, k) : m)
    if (v !== undefined) out[k] = v
  }
  return out
}

// Lists are matched item by item. Items kept here stay the same objects, because the interface holds on to them.
function mergeList(base = [], mine = [], theirs = [], id) {
  const index = list => {
    const map = new Map()
    for (const item of list) {
      let k = id(item)
      while (map.has(k)) k += '+'
      map.set(k, item)
    }
    return map
  }
  const [b, m, t] = [base, mine, theirs].map(index), out = []
  for (const k of new Set([...t.keys(), ...m.keys()])) {
    const here = m.get(k), next = merge(b.get(k), here, t.get(k), (x, y, z) => !x ? y : !y ? x : mergeKeys(z, x, y))
    if (!next) continue
    if (here && next !== here) {
      for (const key of Object.keys(here)) delete here[key]
      Object.assign(here, next)
    }
    out.push(here || next)
  }
  return out
}

// Two versions of one entry are never thrown away: they are kept one after the other.
const ELSEWHERE = '\n\n[Also written on another device]\n\n'
function mergeText(base, mine, theirs) {
  return merge(base || undefined, mine || undefined, theirs || undefined, (m, t) => {
    if (!m || !t) return m || t
    if (m.includes(t)) return m
    if (t.includes(m)) return t
    const parts = m.split(ELSEWHERE), more = t.split(ELSEWHERE).filter(p => !parts.includes(p))
    return more.length ? [...parts, ...more].join(ELSEWHERE) : t
  }) || ''
}
const mergeEntries = (base, mine, theirs) => mergeKeys(base, mine, theirs, (m, t, b) => typeof m === 'string' && typeof t === 'string' ? mergeText(b, m, t) : m)

function mergeSessions(base, mine, theirs) {
  const out = mergeKeys(base, mine, theirs)
  out.sessions = mergeList(base.sessions, mine.sessions, theirs.sessions, s => String(s.start)).sort((a, b) => b.start - a.start)
  out.goals = mergeKeys(base.goals, mine.goals || {}, theirs.goals || {})
  if (mine.kinds || theirs.kinds) out.kinds = mergeList(base.kinds, mine.kinds, theirs.kinds, k => k.id)
  // A timer started on each device: the earlier one ends where the next session begins.
  out.sessions.forEach((s, i) => {
    if (!i || s.end != null) return
    s.end = out.sessions[i - 1].start
    if (s.breaks.at(-1)?.[1] === null) s.breaks.at(-1)[1] = Math.max(s.end, s.breaks.at(-1)[0])
  })
  return out
}
// Plans have no id. Everything but the result is fixed when one is made.
const mergePlans = (base, mine, theirs) => ({
  ...mergeKeys(base, mine, theirs), plans: mergeList(base.plans, mine.plans, theirs.plans, p => JSON.stringify([p.kind, p.text, p.created, p.due]))
})

// One file. Its jobs run one after the other.
class VaultFile {
  constructor(vault, path) { Object.assign(this, {vault, path, queue: Promise.resolve()}) }
  exists() { return !!this.vault.getFileByPath(this.path) }
  run(job) { return this.queue = this.queue.then(job, job) }
  async read() {
    const file = this.vault.getFileByPath(this.path)
    return file ? this.vault.read(file) : null
  }
  // Writes only while the file still holds `seen`. Returns whether it did.
  async replace(seen, text) {
    const file = this.vault.getFileByPath(this.path)
    if (!file) {
      const folder = this.path.slice(0, this.path.lastIndexOf('/'))
      if (!this.vault.getFolderByPath(folder)) await this.vault.createFolder(folder)
      await this.vault.create(this.path, text)
      return true
    }
    const changed = Error('changed')
    try {
      await this.vault.process(file, now => { if (now !== seen) throw changed; return text })
      return true
    } catch (error) { if (error === changed) return false; throw error }
  }
  // The Vault API writes in place, so a crash in the middle of a save could damage the file. This keeps the last good copy.
  async backup(text) {
    try {
      const copy = new VaultFile(this.vault, this.path.replace('/', '/backup/')), old = await copy.read()
      if (old !== text) await copy.replace(old, text)
    } catch { /* The records themselves are fine. */ }
  }
}

// Brings one file and `box` together. box: {data, base, seen, merge, encode, decode}, where `seen` is the file's text
// and `base` its content when they last agreed. Returns whether `data` changed.
async function settle(file, box) {
  let changed = false
  for (let tries = 0; tries < 6; tries++) {
    const text = await file.read()
    if (text !== null && text !== box.seen) {
      const theirs = await box.decode(text), before = copy(box.data)
      const next = box.merge(box.base, box.data, copy(theirs))
      for (const k of Object.keys(box.data)) if (!(k in next)) delete box.data[k]
      Object.assign(box.data, next)
      Object.assign(box, {base: theirs, seen: text})
      changed ||= !same(before, box.data)
    }
    if (text !== null && same(box.data, box.base)) return changed
    const now = copy(box.data), out = await box.encode(now)
    if (await file.replace(text, out)) { Object.assign(box, {base: now, seen: out}); return changed }
  }
  throw Error('The file keeps changing')
}

// Goals, to-dos and sessions: plain JSON.
class PlainFile extends VaultFile {
  constructor(vault, path, empty, merge) {
    super(vault, path)
    this.data = empty
    this.box = {data: empty, base: copy(empty), seen: null, merge, encode: async d => JSON.stringify(d), decode: async t => JSON.parse(t)}
  }
  async load() {
    const text = await this.read()
    if (text === null) return
    const data = JSON.parse(text)
    Object.assign(this.data, data)
    Object.assign(this.box, {base: copy(this.data), seen: text})
    await this.backup(text)
  }
  // Changes stay in memory when a save fails, and are tried again until one works.
  save() {
    clearTimeout(this.again)
    return this.run(async () => {
      try { if (await settle(this, this.box)) this.changed?.(); return true } catch {
        clearTimeout(this.again)
        if (!this.closed) this.again = setTimeout(() => this.save(), 10000)
        return false
      }
    })
  }
  // The file changed outside. A file that is gone is left alone until the next change made here.
  refresh() { return this.exists() ? this.save() : this.queue }
  close() { this.closed = true; clearTimeout(this.again) }
}
