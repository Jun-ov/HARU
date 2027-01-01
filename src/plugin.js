// Obsidian side: loading, locking on leave, commands, settings.
const {Plugin, PluginSettingTab, FileView, Notice, Platform, setIcon, requestUrl} = require('obsidian')

const TYPE = 'haru-diary'
// Records live in the vault, not in the plugin's folder, which Obsidian deletes when the plugin is uninstalled.
const FOLDER = 'HARU'
// On a phone there is no room for HARU's sidebar. Its pages are files in the vault's HARU folder instead, opened from Obsidian's own file list.
const EXT = 'haru'
// Where feedback goes, only when someone presses Send. Nothing else in HARU uses this address.
const FEEDBACK = 'https://baro.baro-focus.workers.dev/haru/feedback'
const PAGES = {Dashboard: 'dashboard', Day: 'day', 'Look back': 'years', Settings: 'settings'}
const ICON = {dashboard: 'layout-dashboard', day: 'sun', years: 'history', settings: 'settings'}
const pagePath = name => `${FOLDER}/${name}.${EXT}`

class AppView extends FileView {
  constructor(leaf, plugin) { super(leaf); this.plugin = plugin; this.allowNoFile = true; this.navigation = true }
  getViewType() { return TYPE }
  getDisplayText() { return this.file?.basename || 'HARU' }
  getIcon() { return 'sun' }
  canAcceptExtension(ext) { return ext === EXT }
  // Runs for the page that is already open too: HARU may have moved on from it since.
  async setState(state, result) {
    await super.setState(state, result)
    this.wanted = state?.file && PAGES[this.file?.basename]
    this.turn()
  }
  turn() {
    if (!this.ui || !this.wanted) return
    const page = this.wanted
    this.wanted = null
    if (this.ui.view() !== page) this.ui.show(page)
  }
  // HARU went to another page by itself: open that page's file, so the file list and the back button keep up.
  turned(page) {
    if (!Platform.isPhone || !this.file || PAGES[this.file.basename] === page) return
    const name = Object.keys(PAGES).find(n => PAGES[n] === page), file = this.app.vault.getFileByPath(pagePath(name))
    if (file) this.leaf.openFile(file)
  }
  onPaneMenu(menu, source) {
    super.onPaneMenu(menu, source)
    if (!Platform.isPhone || !this.ui) return
    const {journal} = this.plugin
    for (const [name, page] of Object.entries(PAGES)) menu.addItem(i => i.setSection('haru').setTitle(name).setIcon(ICON[page]).setChecked(this.ui.view() === page).onClick(() => this.ui.show(page)))
    if (journal.open) menu.addItem(i => i.setSection('haru').setTitle('Lock journal').setIcon('lock').onClick(() => this.ui.lock()))
  }
  // Not awaited: the vault is only ready after Obsidian has opened its tabs, this one included.
  async onOpen() { this.started = this.start() }
  async start() {
    const {plugin} = this
    try { await plugin.ready } catch (error) {
      this.contentEl.createEl('p', {text: `HARU could not read ${error.path || 'its records'}, so it did not open. Nothing was changed. The last good copy is in ${FOLDER}/backup.`})
      return
    }
    if (this.closed) return
    const doc = this.contentEl.ownerDocument, win = doc.defaultView
    this.ui = createApp(this.contentEl, {focus: plugin.focus, plans: plugin.plans, journal: plugin.journal, calendar: plugin.calendar, feedback: text => plugin.feedback(text), icon: setIcon, turned: page => this.turned(page)})
    this.turn()
    // Leaving the tab or the window locks the journal. The timer keeps running.
    const leave = () => this.ui?.lock()
    this.registerEvent(this.app.workspace.on('active-leaf-change', leaf => {
      // On a phone the file list slides over HARU, and choosing a page there is not leaving it.
      if (leaf !== this.leaf && !(Platform.isPhone && leaf && leaf.getRoot() !== this.app.workspace.rootSplit)) leave()
    }))
    // On a phone the window also loses focus to the keyboard and to notifications.
    if (!Platform.isMobile) this.registerDomEvent(win, 'blur', leave)
    this.registerDomEvent(win, 'pagehide', leave)
    this.registerDomEvent(doc, 'visibilitychange', () => { if (doc.hidden) leave() })
  }
  async onClose() { await super.onClose(); this.closed = true; this.ui?.destroy(); this.ui = null; await this.plugin.saved() }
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
    const {vault, workspace} = this.app
    this.journal = new Journal(vault, FOLDER + '/diary.json')
    this.focus = new PlainFile(vault, FOLDER + '/sessions.json', {sessions: [], goals: {}}, mergeSessions)
    // Goals and to-dos are plain text, so they work without the PIN.
    this.plans = new PlainFile(vault, FOLDER + '/plans.json', {plans: []}, mergePlans)
    const files = [this.journal, this.focus, this.plans]
    this.ready = new Promise(done => workspace.onLayoutReady(done)).then(async () => {
      for (const file of [this.focus, this.plans]) await file.load().catch(error => { throw Object.assign(Error(error.message), {path: file.path}) })
      // Sync or another program may change the files while HARU is open.
      for (const file of files) file.changed = () => this.views().forEach(v => v.ui?.refresh())
      const seen = item => files.find(f => f.path === item.path)?.refresh()
      this.registerEvent(vault.on('modify', seen))
      this.registerEvent(vault.on('create', item => { if (item.path === this.journal.path) this.journal.changed(); seen(item) }))
      if (Platform.isPhone) await this.addPages().catch(() => {})
    })
    this.ready.catch(() => {})
    this.registerEvent(workspace.on('quit', tasks => tasks.addPromise(this.saved())))
    const plugin = this
    this.calendar = new CloudCalendar({
      request: requestUrl,
      store: {data: await this.loadData() || {}, save() { return plugin.saveData(this.data) }},
      secret: {get: () => this.app.secretStorage?.getSecret('haru-icloud'), set: v => this.app.secretStorage.setSecret('haru-icloud', v)}
    })
    this.registerView(TYPE, leaf => new AppView(leaf, this))
    this.registerExtensions([EXT], TYPE)
    this.addSettingTab(new Settings(this.app, this))
    this.addRibbonIcon('sun', 'Open HARU', () => this.open())
    this.addCommand({id: 'open', name: 'Open today', callback: () => this.open()})
    this.addCommand({id: 'session-mode', name: 'Open session mode', callback: async () => (await this.open())?.immerse()})
    this.addCommand({id: 'timer', name: 'Start or stop focus', callback: async () => (await this.open())?.toggle()})
    this.addCommand({id: 'lock', name: 'Lock journal', callback: () => this.views().forEach(v => v.ui?.lock())})
  }
  async addPages() {
    const {vault} = this.app
    if (!vault.getFolderByPath(FOLDER)) await vault.createFolder(FOLDER)
    for (const name of Object.keys(PAGES)) if (!vault.getFileByPath(pagePath(name))) await vault.create(pagePath(name), `Opens ${name} in HARU.\n`)
  }
  // The text and HARU's version, nothing else.
  async feedback(text) {
    const r = await requestUrl({url: FEEDBACK, method: 'POST', contentType: 'application/json', body: JSON.stringify({text, version: this.manifest.version}), throw: false})
    return r.status === 200 ? '' : r.status === 429 ? 'Too many messages right now. Try again later.' : 'Try again later.'
  }
  onunload() { this.focus.close(); this.plans.close() }
  saved() { return Promise.all([this.journal, this.focus, this.plans].map(f => f.queue)) }
  views() { return this.app.workspace.getLeavesOfType(TYPE).map(l => l.view).filter(v => v instanceof AppView) }
  async open() {
    const w = this.app.workspace
    let leaf = w.getLeavesOfType(TYPE)[0]
    if (!leaf) { leaf = w.getLeaf('tab'); await leaf.setViewState({type: TYPE, active: true}) }
    await w.revealLeaf(leaf)
    if (!(leaf.view instanceof AppView)) return null
    await leaf.view.started
    return leaf.view.ui
  }
}
