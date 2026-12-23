// Obsidian side: files, encryption, locking on leave, commands, settings.
const {Plugin, PluginSettingTab, ItemView, Notice, setIcon, requestUrl} = require('obsidian')
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const scrypt = require('util').promisify(crypto.scrypt)

const TYPE = 'haru-diary'
// Records live in the vault, not in the plugin's folder, which Obsidian deletes when the plugin is uninstalled.
const FOLDER = 'HARU'
const pinKey = (pin, salt) => scrypt(pin, salt, 32, {N: 131072, r: 8, p: 1, maxmem: 256 * 1024 * 1024})
const bytes = s => Buffer.from(s, 'base64')
const encode = b => b.toString('base64')

// The encrypted diary: AES-256-GCM with a key derived from the PIN by scrypt.
class Journal {
  constructor(file) { this.file = file; this.wipe() }
  wipe() { this.key?.fill(0); this.key = this.entries = this.salt = this.original = null; this.open = false }
  exists() { return fs.existsSync(this.file) }
  async read(pin) {
    const original = fs.readFileSync(this.file, 'utf8'), record = JSON.parse(original)
    const salt = bytes(record.salt), key = await pinKey(pin, salt)
    const cipher = crypto.createDecipheriv('aes-256-gcm', key, bytes(record.iv))
    cipher.setAuthTag(bytes(record.tag))
    const entries = JSON.parse(Buffer.concat([cipher.update(bytes(record.data)), cipher.final()]).toString())
    return {original, salt, key, entries}
  }
  write({original, salt, key, entries}) {
    const iv = crypto.randomBytes(12), cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
    const data = Buffer.concat([cipher.update(JSON.stringify(entries)), cipher.final()])
    const json = JSON.stringify({version: 1, salt: encode(salt), iv: encode(iv), tag: encode(cipher.getAuthTag()), data: encode(data)})
    fs.mkdirSync(path.dirname(this.file), {recursive: true})
    const temp = this.file + '.' + crypto.randomUUID() + '.tmp'
    fs.writeFileSync(temp, json, {mode: 0o600, flag: 'wx'})
    try {
      if (original === null) fs.linkSync(temp, this.file)
      else {
        if (fs.readFileSync(this.file, 'utf8') !== original) throw Error('Changed outside the app')
        fs.renameSync(temp, this.file)
      }
      return json
    } finally { if (fs.existsSync(temp)) fs.unlinkSync(temp) }
  }
  async unlock(pin) {
    try { Object.assign(this, await this.read(pin), {open: true}) } catch { this.wipe(); return false }
    this.opened?.()
    return true
  }
  async create(pin) {
    try {
      const salt = crypto.randomBytes(16), next = {original: null, salt, key: await pinKey(pin, salt), entries: {}}
      next.original = this.write(next)
      Object.assign(this, next, {open: true})
      this.opened?.()
      return true
    } catch { this.wipe(); return false }
  }
  save() { try { this.original = this.write(this); return true } catch { return false } }
  lock() { this.wipe() }
  async changePin(current, next) {
    let old
    try { old = await this.read(current) } catch { return 'Wrong current PIN, or the journal file is unreadable.' }
    const salt = crypto.randomBytes(16), key = await pinKey(next, salt)
    try { this.write({...old, salt, key}) } catch { return 'PIN unchanged. Check file access or outside edits.' } finally { old.key.fill(0); key.fill(0) }
  }
}

// A JSON file that is replaced whole, so a failed write leaves the last good one.
function plainFile(file, empty, failed) {
  return {
    data: fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : empty,
    save() {
      try {
        fs.mkdirSync(path.dirname(file), {recursive: true})
        fs.writeFileSync(file + '.tmp', JSON.stringify(this.data), {mode: 0o600})
        fs.renameSync(file + '.tmp', file)
        return true
      } catch { failed?.(); return false }
    }
  }
}

class AppView extends ItemView {
  constructor(leaf, plugin) { super(leaf); this.plugin = plugin }
  getViewType() { return TYPE }
  getDisplayText() { return 'HARU' }
  getIcon() { return 'sun' }
  async onOpen() {
    const {plugin} = this, doc = this.contentEl.ownerDocument, win = doc.defaultView
    this.ui = createApp(this.contentEl, {focus: plugin.focus, plans: plugin.plans, journal: plugin.journal, calendar: plugin.calendar, icon: setIcon})
    // Leaving the tab or the window locks the journal. The timer keeps running.
    const leave = () => this.ui?.lock()
    this.registerEvent(this.app.workspace.on('active-leaf-change', leaf => { if (leaf !== this.leaf) leave() }))
    this.registerDomEvent(win, 'blur', leave)
    this.registerDomEvent(win, 'pagehide', leave)
    this.registerDomEvent(doc, 'visibilitychange', () => { if (doc.hidden) leave() })
  }
  async onClose() { this.ui?.destroy(); this.ui = null }
}

class Settings extends PluginSettingTab {
  constructor(app, plugin) { super(app, plugin); this.plugin = plugin }
  display() {
    const root = this.containerEl
    root.empty()
    root.createEl('h2', {text: 'Change PIN'})
    if (!this.plugin.journal.exists()) { root.createEl('p', {text: 'Open HARU to choose your first PIN.'}); return }
    root.createEl('p', {text: 'This locks the journal and encrypts it again with the new PIN. A forgotten PIN cannot be recovered.'})
    const form = root.createEl('form')
    form.style.cssText = 'display:grid;gap:14px;max-width:360px'
    const field = text => {
      const label = form.createEl('label', {text})
      label.style.cssText = 'display:grid;gap:6px'
      return label.createEl('input', {attr: {type: 'password', inputmode: 'numeric', autocomplete: 'off', maxlength: '32'}})
    }
    const current = field('Current PIN'), next = field('New PIN, 6–32 digits'), repeat = field('Repeat new PIN')
    const message = form.createDiv({attr: {role: 'status'}})
    const go = form.createEl('button', {text: 'Change PIN', cls: 'mod-cta', attr: {type: 'submit'}})
    form.onsubmit = async e => {
      e.preventDefault()
      if (go.disabled) return
      if (!/^\d{6,32}$/.test(next.value)) return message.setText('Use 6–32 digits.')
      if (next.value !== repeat.value) return message.setText('The new PINs do not match.')
      go.disabled = true
      for (const view of this.plugin.views()) view.ui?.lock()
      const problem = await this.plugin.journal.changePin(current.value, next.value)
      go.disabled = false
      if (!problem) form.reset()
      message.setText(problem || 'PIN changed. Unlock HARU with the new one.')
    }
  }
  hide() { this.containerEl.empty() }
}

module.exports = class Haru extends Plugin {
  async onload() {
    const file = name => path.join(this.app.vault.adapter.getBasePath(), FOLDER, name)
    this.journal = new Journal(file('diary.json'))
    this.focus = plainFile(file('sessions.json'), {sessions: [], goals: {}}, () => new Notice('Sessions could not be saved. Check disk access.'))
    // Goals and to-dos are plain text, so they work without the PIN.
    this.plans = plainFile(file('plans.json'), {plans: []})
    const plugin = this
    this.calendar = new CloudCalendar({
      request: requestUrl,
      store: {data: await this.loadData() || {}, save() { return plugin.saveData(this.data) }},
      secret: {get: () => this.app.secretStorage?.getSecret('haru-icloud'), set: v => this.app.secretStorage.setSecret('haru-icloud', v)}
    })
    this.registerView(TYPE, leaf => new AppView(leaf, this))
    this.addSettingTab(new Settings(this.app, this))
    this.addRibbonIcon('sun', 'Open HARU', () => this.open())
    this.addCommand({id: 'open', name: 'Open today', callback: () => this.open()})
    this.addCommand({id: 'session-mode', name: 'Open session mode', callback: async () => (await this.open())?.immerse()})
    this.addCommand({id: 'timer', name: 'Start or stop focus', callback: async () => (await this.open())?.toggle()})
    this.addCommand({id: 'lock', name: 'Lock journal', callback: () => this.views().forEach(v => v.ui?.lock())})
  }
  views() { return this.app.workspace.getLeavesOfType(TYPE).map(l => l.view).filter(v => v instanceof AppView) }
  async open() {
    const w = this.app.workspace
    let leaf = w.getLeavesOfType(TYPE)[0]
    if (!leaf) { leaf = w.getLeaf('tab'); await leaf.setViewState({type: TYPE, active: true}) }
    await w.revealLeaf(leaf)
    return leaf.view instanceof AppView ? leaf.view.ui : null
  }
}
