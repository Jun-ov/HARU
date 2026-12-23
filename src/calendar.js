// iCloud Calendar over CalDAV, read only: PROPFIND and REPORT are the only requests this file can send.
// Events stay in memory. Only the account name and the hidden calendars are saved; the password goes to secret storage.
const CALDAV = 'urn:ietf:params:xml:ns:caldav'
const FRESH = 600000, RETRY = 60000

// Every occurrence in one iCalendar file that touches lo..hi.
function occurrences(text, lo, hi) {
  const root = new ICAL.Component(ICAL.parse(text)), out = []
  const all = root.getAllSubcomponents('vevent').filter(c => c.hasProperty('dtstart'))
  const add = (item, start, end) => {
    if (String(item.component.getFirstPropertyValue('status')).toUpperCase() === 'CANCELLED') return
    const a = +start.toJSDate(), b = Math.max(a, +end.toJSDate())
    if (a < hi && (b > lo || a === b && a >= lo)) out.push({start: a, end: b, allDay: start.isDate, title: item.summary || 'Untitled event', location: item.location || ''})
  }
  const moved = all.filter(c => c.hasProperty('recurrence-id'))
  for (const c of all.filter(c => !moved.includes(c))) {
    const event = new ICAL.Event(c, {exceptions: moved})
    if (!event.isRecurring()) { add(event, event.startDate, event.endDate); continue }
    // Changed occurrences may have moved to another day, so they are added on their own below.
    const changed = new Set(moved.map(m => String(m.getFirstPropertyValue('recurrence-id'))))
    const steps = event.iterator()
    for (let next; (next = steps.next()) && +next.toJSDate() < hi;) {
      if (changed.has(String(next))) continue
      const one = event.getOccurrenceDetails(next)
      add(one.item, one.startDate, one.endDate)
    }
  }
  for (const c of moved) {
    const event = new ICAL.Event(c)
    add(event, event.startDate, event.endDate)
  }
  return out
}

class CloudCalendar {
  // `store` holds {account, hidden} and saves it; `secret` reads and writes the password.
  constructor({request, store, secret, parse = text => new DOMParser().parseFromString(text, 'text/xml')}) {
    Object.assign(this, {request, store, secret, parse, version: 0})
    this.reset()
    if (this.account && secret.get()) this.open()
  }
  get account() { return this.store.data.account || '' }
  reset() {
    this.run = {}
    this.calendars = []
    this.months = new Map()
    this.status = 'off'
    this.problem = ''
    this.updated = null
    this.version++
  }
  async ask(method, url, depth, body, login) {
    if (method !== 'PROPFIND' && method !== 'REPORT') throw Error('Read only')
    // Server answers name the next address, so make sure the password never leaves Apple.
    const {protocol, hostname} = new URL(url)
    if (protocol !== 'https:' || !/(^|\.)icloud\.com(\.cn)?$/.test(hostname)) throw Error('Unexpected address')
    const response = await this.request({
      url, method, throw: false, contentType: 'application/xml; charset=utf-8', body: '<?xml version="1.0" encoding="utf-8"?>' + body,
      headers: {Authorization: 'Basic ' + Buffer.from(login.account + ':' + login.password).toString('base64'), Depth: String(depth)}
    })
    if (response.status === 401 || response.status === 403) throw Object.assign(Error('refused'), {refused: true})
    if (response.status >= 300) throw Error('iCloud answered ' + response.status)
    return this.parse(response.text)
  }
  async discover(login) {
    const find = async (url, space, name) => {
      const xml = await this.ask('PROPFIND', url, 0, `<d:propfind xmlns:d="DAV:" xmlns:c="${CALDAV}"><d:prop><${space === 'DAV:' ? 'd' : 'c'}:${name}/></d:prop></d:propfind>`, login)
      const href = xml.getElementsByTagNameNS(space, name)[0]?.getElementsByTagNameNS('DAV:', 'href')[0]?.textContent.trim()
      if (!href) throw Error('No calendars found')
      return new URL(href, url).href
    }
    const home = await find(await find('https://caldav.icloud.com/', 'DAV:', 'current-user-principal'), CALDAV, 'calendar-home-set')
    const xml = await this.ask('PROPFIND', home, 1, `<d:propfind xmlns:d="DAV:" xmlns:c="${CALDAV}" xmlns:a="http://apple.com/ns/ical/"><d:prop><d:displayname/><d:resourcetype/><c:supported-calendar-component-set/><a:calendar-color/></d:prop></d:propfind>`, login)
    return [...xml.getElementsByTagNameNS('DAV:', 'response')].flatMap(r => {
      const text = (space, name) => r.getElementsByTagNameNS(space, name)[0]?.textContent.trim() || ''
      const kinds = [...r.getElementsByTagNameNS(CALDAV, 'comp')].map(c => c.getAttribute('name'))
      if (!r.getElementsByTagNameNS(CALDAV, 'calendar').length || kinds.length && !kinds.includes('VEVENT')) return []
      const color = text('http://apple.com/ns/ical/', 'calendar-color').match(/^#[0-9a-f]{6}/i)
      return [{id: new URL(text('DAV:', 'href'), home).href, name: text('DAV:', 'displayname') || 'Calendar', color: color ? color[0] : '#8e8e93'}]
    })
  }
  explain(error) {
    return error.refused ? 'Apple did not accept this email and app-specific password.' : 'iCloud could not be reached. Check the connection and try again.'
  }
  // Returns what went wrong, or nothing.
  async connect(account, password) {
    const run = this.run = {}
    let calendars
    try { calendars = await this.discover({account, password}) } catch (error) { return this.explain(error) }
    if (run !== this.run) return
    try { this.secret.set(password) } catch { return 'The password could not be stored safely, so nothing was connected. Obsidian 1.11.4 or later is needed.' }
    this.store.data = {account, hidden: []}
    this.store.save()
    this.reset()
    this.calendars = calendars
    this.status = 'on'
  }
  async open() {
    const run = this.run
    this.status = 'connecting'
    this.version++
    try {
      const calendars = await this.discover({account: this.account, password: this.secret.get()})
      if (run !== this.run) return
      Object.assign(this, {calendars, status: 'on', problem: ''})
    } catch (error) {
      if (run !== this.run) return
      Object.assign(this, {status: 'error', problem: this.explain(error), tried: Date.now(), refused: !!error.refused})
    }
    this.version++
  }
  disconnect() {
    this.secret.set('')
    this.store.data = {}
    this.store.save()
    this.reset()
  }
  refresh() {
    for (const m of this.months.values()) m.at = 0
    if (this.status === 'error') this.open()
    this.version++
  }
  shown(id) { return !(this.store.data.hidden || []).includes(id) }
  toggle(id) {
    const hidden = this.store.data.hidden || []
    this.store.data.hidden = this.shown(id) ? [...hidden, id] : hidden.filter(x => x !== id)
    this.store.save()
    this.version++
  }
  async load(month, slot) {
    const run = this.run, [y, m] = month.split('-').map(Number)
    const lo = +new Date(y, m - 1, 1), hi = +new Date(y, m, 1), stamp = t => new Date(t).toISOString().replace(/[-:]|\.\d+/g, '')
    slot.busy = true
    try {
      const login = {account: this.account, password: this.secret.get()}
      const lists = await Promise.all(this.calendars.map(async c => {
        const xml = await this.ask('REPORT', c.id, 1, `<c:calendar-query xmlns:d="DAV:" xmlns:c="${CALDAV}"><d:prop><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"><c:time-range start="${stamp(lo)}" end="${stamp(hi)}"/></c:comp-filter></c:comp-filter></c:filter></c:calendar-query>`, login)
        return [...xml.getElementsByTagNameNS(CALDAV, 'calendar-data')].flatMap(d => {
          // One unreadable event must not hide the others.
          try { return occurrences(d.textContent, lo, hi).map(e => ({...e, calendar: c})) } catch { return [] }
        })
      }))
      if (run !== this.run) return
      slot.events = lists.flat().sort((a, b) => a.start - b.start || b.end - a.end)
      slot.at = this.updated = Date.now()
      this.problem = ''
    } catch (error) {
      if (run !== this.run) return
      slot.at = Date.now() - FRESH + RETRY
      this.problem = this.explain(error)
    } finally { slot.busy = false }
    this.version++
  }
  // What is known now for a day. Missing or old months load in the background and raise `version`.
  events(date, lo, hi) {
    if (this.status === 'error' && !this.refused && Date.now() - this.tried > RETRY) this.open()
    if (this.status !== 'on') return []
    const month = date.slice(0, 7)
    if (!this.months.has(month)) this.months.set(month, {at: 0, events: []})
    const slot = this.months.get(month)
    if (!slot.busy && Date.now() - slot.at > FRESH) this.load(month, slot)
    return slot.events.filter(e => e.start < hi && (e.end > lo || e.start === e.end && e.start >= lo) && this.shown(e.calendar.id))
  }
}
