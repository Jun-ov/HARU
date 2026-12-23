// Checks where records are kept and that the journal is encrypted. Usage: node build.js && node test/storage.js
const fs = require('fs'), os = require('os'), path = require('path'), Module = require('module')
class Base { constructor(app, manifest) { this.app = app; this.manifest = manifest } addSettingTab() {} registerView() {} addRibbonIcon() {} addCommand() {} async loadData() { return this.saved } async saveData(d) { this.saved = d } }
const load = Module._load
Module._load = (name, ...rest) => name === 'obsidian' ? {Plugin: Base, ItemView: class {}, PluginSettingTab: class {}, Notice: class {}} : load(name, ...rest)
const Haru = require('../main.js')
const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'haru-')), folder = path.join(vault, 'HARU')
const app = {vault: {adapter: {getBasePath: () => vault}, configDir: '.obsidian'}}
const start = async () => { const p = new Haru(app, {id: 'haru'}); await p.onload(); return p }
const check = (name, ok) => { console.log(ok ? 'ok  ' : 'FAIL', name); if (!ok) process.exitCode = 1 }
;(async () => {
  let p = await start()
  check('starting writes nothing', !fs.existsSync(folder))
  check('first journal', await p.journal.create('123456'))
  p.journal.entries['2026-01-01'] = 'secret words'
  check('entry saved', p.journal.save())
  p.plans.data.plans.push({kind: 'Goal', text: 'plan words'})
  p.focus.data.sessions.push({start: 1, end: 2, breaks: []})
  check('plans and sessions saved', p.plans.save() && p.focus.save())
  check('all three files are in the vault folder', fs.readdirSync(folder).sort().join() === 'diary.json,plans.json,sessions.json')
  check('nothing in the config folder', !fs.existsSync(path.join(vault, '.obsidian')))
  check('entry is not readable on disk', !fs.readFileSync(path.join(folder, 'diary.json'), 'utf8').includes('secret'))
  p = await start()
  check('locked after a restart, the rest is there', !p.journal.open && p.plans.data.plans.length === 1 && p.focus.data.sessions.length === 1)
  check('wrong PIN refused', !await p.journal.unlock('654321'))
  check('right PIN opens it', await p.journal.unlock('123456') && p.journal.entries['2026-01-01'] === 'secret words')
  check('PIN changes', !await p.journal.changePin('123456', '111111') && await p.journal.unlock('111111'))
  fs.appendFileSync(path.join(folder, 'diary.json'), ' ')
  check('a change made elsewhere is not overwritten', !p.journal.save())
  fs.rmSync(vault, {recursive: true})
})()
