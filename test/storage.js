// Checks how records are kept, encrypted and combined, against a stand-in for the Vault API. Usage: node build.js && node test/storage.js
const Module = require('module'), node = require('crypto')
class Base { constructor(app, manifest) { this.app = app; this.manifest = manifest } addSettingTab() {} registerExtensions() {} registerView() {} registerEvent() {} addRibbonIcon() {} addCommand() {} async loadData() { return this.saved } async saveData(d) { this.saved = d } }
const load = Module._load, used = []
Module._load = (name, ...rest) => {
  if (name === 'obsidian') return {Plugin: Base, FileView: class {}, PluginSettingTab: class {}, Notice: class {}, Platform: {}}
  if (!/main\.js$/.test(name)) used.push(name)
  return load(name, ...rest)
}
const {Buffer: keep} = globalThis
delete globalThis.Buffer
const Haru = require('../main.js')
globalThis.Buffer = keep

// Files in memory. `broken` makes every write fail, as a full disk would.
class Vault {
  files = new Map(); folders = new Set(); listeners = []; broken = false
  async pause() { await new Promise(r => setImmediate(r)); if (this.broken) throw Error('No space') }
  getFileByPath(path) { return this.files.has(path) ? {path} : null }
  getFolderByPath(path) { return this.folders.has(path) ? {path} : null }
  async read(f) { await new Promise(r => setImmediate(r)); return this.files.get(f.path) }
  async createFolder(p) { await this.pause(); this.folders.add(p) }
  async create(p, text) { await this.pause(); if (this.files.has(p)) throw Error('File already exists.'); this.files.set(p, text) }
  async process(f, change) { await this.pause(); const next = change(this.files.get(f.path)); this.files.set(f.path, next); return next }
  on(name, fn) { this.listeners.push(fn) }
  // What sync does: the file is replaced from outside.
  put(path, text) { this.files.set(path, text); this.listeners.forEach(fn => fn({path})) }
}
const start = async vault => {
  const p = new Haru({vault, workspace: {onLayoutReady: fn => setImmediate(fn), on() {}, getLeavesOfType: () => []}}, {id: 'haru'})
  await p.onload()
  await p.ready
  return p
}
const check = (name, ok) => { console.log(ok ? 'ok  ' : 'FAIL', name); if (!ok) process.exitCode = 1 }
const D = 'HARU/diary.json', S = 'HARU/sessions.json', P = 'HARU/plans.json', B = f => f.replace('/', '/backup/')

// The journal as HARU 2.4.1 and earlier wrote it, with Node.js.
function oldDiary(pin, entries) {
  const salt = node.randomBytes(16), iv = node.randomBytes(12)
  const cipher = node.createCipheriv('aes-256-gcm', node.scryptSync(pin, salt, 32, {N: 131072, r: 8, p: 1, maxmem: 2 ** 28}), iv)
  const data = Buffer.concat([cipher.update(JSON.stringify(entries)), cipher.final()]), b = x => x.toString('base64')
  return JSON.stringify({version: 1, salt: b(salt), iv: b(iv), tag: b(cipher.getAuthTag()), data: b(data)})
}
function openAsOld(pin, text) {
  const r = JSON.parse(text), b = s => Buffer.from(s, 'base64')
  const d = node.createDecipheriv('aes-256-gcm', node.scryptSync(pin, b(r.salt), 32, {N: 131072, r: 8, p: 1, maxmem: 2 ** 28}), b(r.iv))
  d.setAuthTag(b(r.tag))
  return JSON.parse(Buffer.concat([d.update(b(r.data)), d.final()]).toString())
}

;(async () => {
  check('needs nothing from Node.js', used.length === 0)
  let v = new Vault(), p = await start(v)
  check('starting writes nothing', v.files.size === 0)
  check('first journal', await p.journal.create('123456'))
  p.journal.entries['2026-01-01'] = 'secret words 하루 ☀️'
  check('entry saved', await p.journal.save())
  p.plans.data.plans.push({kind: 'Goal', text: 'plan words', created: '2026-01-01', due: '2026-01-02', result: null})
  p.focus.data.sessions.push({start: 1, end: 2, breaks: []})
  check('plans and sessions saved', await p.plans.save() && await p.focus.save())
  check('all three files are in the vault folder', [...v.files.keys()].sort().join() === [D, P, S].join())
  check('entry is not readable on disk', !v.files.get(D).includes('secret'))
  check('earlier versions can still open the journal', openAsOld('123456', v.files.get(D))['2026-01-01'] === 'secret words 하루 ☀️')
  p = await start(v)
  check('locked after a restart, the rest is there', !p.journal.open && p.plans.data.plans.length === 1 && p.focus.data.sessions.length === 1)
  check('wrong PIN refused', !await p.journal.unlock('654321') && !p.journal.open)
  check('right PIN opens it', await p.journal.unlock('123456') && p.journal.entries['2026-01-01'] === 'secret words 하루 ☀️')
  check('last good copies are kept', [D, S, P].every(f => v.files.get(B(f)) === v.files.get(f)))
  p.journal.entries['2026-01-02'] = 'typed just before locking'
  const late = p.journal.save()
  p.journal.lock()
  check('locking right after a save keeps it', await late && !p.journal.entries && openAsOld('123456', v.files.get(D))['2026-01-02'] === 'typed just before locking')
  check('PIN changes', !await p.journal.changePin('123456', '111111') && !await p.journal.unlock('123456') && await p.journal.unlock('111111'))

  // A journal from an earlier version, large enough to be encoded in several pieces.
  const many = Object.fromEntries(Array.from({length: 2000}, (_, i) => ['day' + i, '오늘은 조용했다. '.repeat(20)]))
  v = new Vault(); v.folders.add('HARU'); v.files.set(D, oldDiary('246810', many))
  p = await start(v)
  check('a journal from 2.4.1 opens', await p.journal.unlock('246810') && JSON.stringify(p.journal.entries) === JSON.stringify(many))

  // The same journal open here while sync brings a version from another device.
  p.journal.entries.day0 = 'mine'
  p.journal.entries.day1 = 'both, here'
  const other = {...many, day1: 'both, there', day2: 'theirs', new: 'added there'}
  delete other.day3
  // Same key, as another device with the same PIN would have.
  const twin = await start(v)
  await twin.journal.unlock('246810')
  for (const k of Object.keys(twin.journal.entries)) if (!(k in other)) delete twin.journal.entries[k]
  Object.assign(twin.journal.entries, other)
  await twin.journal.save()
  const twinText = v.files.get(D)
  check('saving combines both', await p.journal.save())
  const e = openAsOld('246810', v.files.get(D))
  check('edits to different days are all kept', e.day0 === 'mine' && e.day2 === 'theirs' && e.new === 'added there' && !('day3' in e))
  check('two versions of one entry are both kept', e.day1.startsWith('both, here') && e.day1.endsWith('both, there') && e.day1.includes('another device'))
  await twin.journal.refresh()
  check('the other device ends up the same', JSON.stringify(Object.entries(twin.journal.entries).sort()) === JSON.stringify(Object.entries(p.journal.entries).sort()))
  const settled = v.files.get(D)
  await p.journal.refresh(); await twin.journal.refresh()
  check('and then nobody writes again', v.files.get(D) === settled && settled !== twinText)
  v.put(D, oldDiary('999999', {a: 'b'}))
  const foreign = v.files.get(D)
  p.journal.entries.day0 = 'again'
  check('a journal with another PIN is not overwritten', !await p.journal.save() && v.files.get(D) === foreign)

  // Sessions and plans on two devices.
  v = new Vault()
  const a = await start(v), session = (start, more) => ({start, end: start + 10, category: 'x', note: '', breaks: [], ...more})
  Object.assign(a.focus.data, {kinds: [{id: 'x', name: 'X', color: 'accent'}], sessions: [session(300), session(200), session(100)]})
  a.plans.data.plans.push({kind: 'To-do', text: 'one', created: 'd', due: 'd', result: null}, {kind: 'To-do', text: 'two', created: 'd', due: 'd', result: null})
  await a.focus.save(); await a.plans.save()
  const b = await start(v)
  const held = b.focus.data.sessions[0]
  a.focus.data.sessions[0].note = 'named on a'
  a.focus.data.sessions.pop()
  a.focus.data.goals.d = 60
  a.plans.data.plans[0].result = 'yes'
  await a.focus.save(); await a.plans.save()
  b.focus.data.sessions[0].category = 'y'
  b.focus.data.sessions.unshift(session(400, {end: null}))
  b.plans.data.plans.push({kind: 'Goal', text: 'three', created: 'd', due: 'd', result: null})
  await b.focus.save(); await b.plans.save()
  let s = JSON.parse(v.files.get(S))
  check('sessions from both, a deletion included', s.sessions.map(x => x.start).join() === '400,300,200' && s.goals.d === 60)
  check('two changes to one session are both kept', s.sessions[1].note === 'named on a' && s.sessions[1].category === 'y')
  check('objects the screen holds stay the same', b.focus.data.sessions[1] === held && held.note === 'named on a')
  check('plans from both', JSON.parse(v.files.get(P)).plans.map(x => x.text + x.result).join() === 'oneyes,twonull,threenull')
  a.focus.data.sessions.unshift(session(500, {end: null}))
  await a.focus.save()
  s = JSON.parse(v.files.get(S))
  check('of two running timers the earlier one ends', s.sessions[0].end === null && s.sessions[1].end === 500)
  await b.focus.refresh()
  const text = v.files.get(S)
  await a.focus.refresh(); await b.focus.refresh()
  check('sessions settle too', v.files.get(S) === text)

  // Failures.
  v.broken = true
  a.focus.data.goals.d = 90
  check('a failed save says so and changes nothing', !await a.focus.save() && v.files.get(S) === text)
  v.broken = false
  check('and works later', await a.focus.save() && JSON.parse(v.files.get(S)).goals.d === 90)
  v.files.set(S, '{"sessions":[{"sta')
  let problem
  await start(v).catch(e => { problem = e })
  check('a damaged file stops the start and is left alone', problem?.path === S && v.files.get(S) === '{"sessions":[{"sta')
  check('its last good copy is there', JSON.parse(v.files.get(B(S))).sessions.length === 3)
  a.onunload(); b.onunload()
})()
