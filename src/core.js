// The whole interface. It knows nothing about Obsidian or files: `host` supplies those.
//
// host.focus    {data:{sessions,goals,kinds}, save()}
// host.plans    {data:{plans}, save()}
// host.journal  {exists(), open, entries, unlock(pin), create(pin), save(), lock()}
// save() is a promise of whether it worked. Changes show at once; `refresh` redraws after a change made elsewhere.
// host.icon(el,name)
// host.feedback(text)  sends it, and is a promise of what went wrong: '' when nothing did
function createApp(root, host) {
  const doc = root.ownerDocument, win = doc.defaultView
  const focus = host.focus, journal = host.journal, calendar = host.calendar
  const LOCK_AFTER = 300000
  const DAY = 86400000

  // ---------- time ----------
  const pad = n => String(n).padStart(2, '0')
  const dayOf = (t = Date.now()) => {
    const d = new Date(t)
    return [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())].join('-')
  }
  const shift = (date, n) => {
    const d = new Date(date + 'T12:00:00Z')
    d.setUTCDate(d.getUTCDate() + n)
    return d.toISOString().slice(0, 10)
  }
  const bounds = date => {
    const d = new Date(date + 'T00:00:00'), lo = +d
    return [lo, d.setDate(d.getDate() + 1)]
  }
  const pretty = (date, options) => new Date(date + 'T12:00:00').toLocaleDateString('en-US', options)
  const time = t => new Date(t).toLocaleTimeString('en-GB', {hour: '2-digit', minute: '2-digit'})
  const clock = ms => {
    const n = Math.floor(ms / 1000)
    return [Math.floor(n / 3600), Math.floor(n / 60) % 60, n % 60].map(pad).join(':')
  }
  const short = ms => {
    const m = Math.floor(ms / 60000)
    return m < 60 ? m + 'm' : Math.floor(m / 60) + 'h' + (m % 60 ? ' ' + m % 60 + 'm' : '')
  }

  // ---------- sessions ----------
  // Focus types: {id, name, color, gone}. A session stores the id, so renaming a type never touches the sessions.
  // A deleted type that has sessions stays in the list as `gone`, to keep their name and color.
  // Records from before types could be chosen have none saved, and used these two.
  const FIRST_KINDS = [{id: 'Academic', name: 'Academic', color: 'accent'}, {id: 'Project', name: 'Project', color: 'green'}]
  const COLORS = [['accent', 'Theme color'], ['green', 'Green'], ['orange', 'Orange'], ['violet', 'Violet'], ['pink', 'Pink'], ['teal', 'Teal'], ['yellow', 'Yellow'], ['red', 'Red'], ['blue', 'Blue'], ['gray', 'Gray']]
  const MAX_KINDS = 8
  const allKinds = () => focus.data.kinds?.length ? focus.data.kinds : focus.data.sessions.length ? FIRST_KINDS : []
  const isNew = () => !allKinds().length
  const kindIds = () => allKinds().filter(k => !k.gone).map(k => k.id)
  const kindName = id => allKinds().find(k => k.id === id)?.name || ''
  const kindOf = s => {
    const all = allKinds(), id = s?.category || 'Academic'
    return all.some(k => k.id === id) ? id : all[0]?.id
  }
  const chosen = () => kindIds().includes(state.kind) ? state.kind : kindIds()[0]
  const paused = s => s.breaks.at(-1)?.[1] === null
  const active = () => {
    const s = focus.data.sessions[0]
    return s && s.end == null ? s : null
  }
  function metrics(s, now, lo = 0, hi = Infinity) {
    const start = Math.max(s.start, lo), end = Math.min(s.end ?? now, hi)
    const total = Math.max(0, end - start)
    const rest = s.breaks.reduce((sum, [a, b]) => sum + Math.max(0, Math.min(end, b ?? now) - Math.max(start, a)), 0)
    return {start, end, focus: total - rest, rest}
  }
  function summary(date, now = Date.now()) {
    const [lo, hi] = bounds(date)
    const rows = focus.data.sessions
      .filter(s => !s.deleted && s.start >= lo && s.start < hi)
      .map(s => ({s, ...metrics(s, now)}))
    const sum = Object.fromEntries(allKinds().map(k => [k.id, 0]))
    for (const r of rows) sum[kindOf(r.s)] += r.focus
    const goal = (focus.data.goals[date] || 0) * 60000
    const total = rows.reduce((t, r) => t + r.focus, 0)
    return {rows, sum, total, goal, percent: goal ? Math.floor(total * 100 / goal) : 0}
  }
  // The stretches of focus between breaks.
  function stretches(s, now) {
    const out = []
    let from = s.start
    for (const [a, b] of s.breaks) {
      if (a > from) out.push([from, a])
      from = b ?? now
    }
    const end = s.end ?? now
    if (end > from) out.push([from, end])
    return out
  }
  const plans = () => host.plans.data.plans
  const nameOf = s => s.note || 'Untitled session'

  // ---------- state ----------
  const state = {
    date: dayOf(), view: 'day', range: 7, end: null, only: null, chart: 'lines', immersive: false, trash: false,
    adding: null, kind: null, setup: [], typeText: '', typeColor: null, typeError: '', draft: '', planKind: 'To-do', planText: '', planDue: null,
    edits: new Map(), feedback: {text: '', busy: false, error: ''}, last: Date.now()
  }
  let dirty = false, pending = null, live = [], frame = 0, dead = false, stale = false, unlocking = false, syncEntry = null
  const cleanup = []
  const onPhone = () => doc.body.classList.contains('is-phone')

  // ---------- DOM ----------
  function h(tag, props, ...kids) {
    const el = doc.createElement(tag)
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue
      if (k.startsWith('on')) el[k] = v
      else if (k === 'value') el.value = v
      else el.setAttribute(k, v === true ? '' : v)
    }
    el.append(...kids.flat().filter(k => k != null && k !== false))
    return el
  }
  const icon = name => {
    const el = h('span', {class: 'hm-icon', 'aria-hidden': 'true'})
    host.icon(el, name)
    return el
  }
  const iconButton = (name, label, onclick, more) =>
    h('button', {type: 'button', class: 'hm-ib', 'aria-label': label, title: label, onclick, ...more}, icon(name))
  const button = (text, onclick, cls = '', more) => h('button', {type: 'button', class: 'hm-b ' + cls, onclick, ...more}, text)
  const segmented = (label, options, value, pick) =>
    h('div', {class: 'hm-seg', role: 'group', 'aria-label': label}, options.map(([id, text]) =>
      h('button', {type: 'button', 'aria-pressed': String(id === value), onclick: () => pick(id)}, text)))
  const dot = (id, cls = '') => h('i', {class: 'hm-dot ' + cls, style: tint(id)})
  // A session being edited can still have a deleted type.
  const kindPicker = (value, pick) => segmented('Focus type', [...kindIds(), ...(kindIds().includes(value) ? [] : [value])].map(k => [k, [dot(k), kindName(k)]]), value, pick)
  const shares = (sum, top) => allKinds().map(({id}) => sum[id] > 0 && h('i', {style: `${tint(id)};width:${sum[id] / top * 100}%`}))
  function svg(parent, tag, attrs, text) {
    const el = doc.createElementNS('http://www.w3.org/2000/svg', tag)
    for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, v)
    if (text != null) el.textContent = text
    parent.append(el)
    return el
  }
  const paint = color => /^#[0-9a-f]{6}$/i.test(color) ? color : `var(--hm-${COLORS.some(c => c[0] === color) ? color : 'accent'})`
  const ink = id => paint(allKinds().find(k => k.id === id)?.color)
  const tint = id => '--kind:' + ink(id)
  // Lines differ by dash as well as color.
  const dashes = id => ['', '6 5', '2 5', '12 5', '12 4 2 4', '4 3', '8 3 2 3 2 3', '1 4'][allKinds().findIndex(k => k.id === id) % 8]

  const rail = h('nav', {class: 'hm-rail', 'aria-label': 'Sections'}), page = h('div', {class: 'hm-page'})
  const tip = h('div', {class: 'hm-tip', hidden: true})
  let tipTimer
  function hover(el, lines) {
    el.addEventListener('pointerenter', () => {
      clearTimeout(tipTimer)
      tip.replaceChildren(...lines().map((t, i) => typeof t === 'string' ? h(i ? 'span' : 'b', null, t) : t))
      tip.hidden = false
      const box = page.getBoundingClientRect(), at = el.getBoundingClientRect()
      const x = Math.min(Math.max(at.left + at.width / 2 - box.left, tip.offsetWidth / 2 + 8), box.width - tip.offsetWidth / 2 - 8)
      const above = at.top - box.top - tip.offsetHeight - 6
      tip.style.left = x + 'px'
      tip.style.top = page.scrollTop + root.scrollTop + (above > 4 ? above : at.bottom - box.top + 6) + 'px'
    })
    // A finger leaves as soon as it taps, so what it opened stays for a moment.
    el.addEventListener('pointerleave', e => {
      clearTimeout(tipTimer)
      if (e.pointerType === 'mouse') tip.hidden = true
      else tipTimer = setTimeout(() => { tip.hidden = true }, 2500)
    })
  }

  const toastBox = h('div', {class: 'hm-toast', role: 'status'})
  let toastTimer
  function toast(text, undo) {
    clearTimeout(toastTimer)
    const close = () => toastBox.replaceChildren()
    toastBox.replaceChildren(h('span', null, text))
    if (undo) toastBox.append(button('Undo', () => { close(); undo() }))
    toastTimer = setTimeout(close, undo ? 8000 : 4000)
  }

  // ---------- calendar ----------
  // One calendar for every date in the app. `marks` adds focus bars and journal dots.
  let popover = null
  function closePopover(refocus) {
    if (!popover) return
    const {el, anchor} = popover
    popover = null
    el.remove()
    anchor.setAttribute('aria-expanded', 'false')
    if (refocus) anchor.focus({preventScroll: true})
  }
  function openPopover(anchor, el, left) {
    closePopover()
    page.append(el)
    popover = {el, anchor}
    anchor.setAttribute('aria-expanded', 'true')
    placePopover(anchor, el, left)
  }
  function placePopover(anchor, el, left) {
    const box = page.getBoundingClientRect(), a = anchor.getBoundingClientRect()
    el.style.left = Math.max(8, Math.min(left ? a.left - box.left : a.right - box.left - el.offsetWidth, page.clientWidth - el.offsetWidth - 8)) + 'px'
    const below = a.bottom - box.top + 6, above = a.top - box.top - el.offsetHeight - 6
    el.style.top = page.scrollTop + (below + el.offsetHeight > page.clientHeight && above > 0 ? above : below) + 'px'
  }
  function openCalendar(anchor, {value, min = '0001-01-01', max = '9999-12-31', marks, pick}) {
    if (popover?.anchor === anchor) return closePopover(true)
    const clamp = d => d < min ? min : d > max ? max : d
    let at = clamp(value), months = false
    const el = h('div', {class: 'hm-calendar', role: 'dialog', 'aria-label': 'Choose a date'})
    // Moves by whole months and keeps the day where the month has it.
    const byMonth = (date, n) => {
      const first = new Date(date.slice(0, 8) + '01T12:00:00Z')
      first.setUTCMonth(first.getUTCMonth() + n)
      if (first.getUTCFullYear() < 1 || first.getUTCFullYear() > 9999) return date
      const last = new Date(first)
      last.setUTCMonth(last.getUTCMonth() + 1, 0)
      return clamp(first.toISOString().slice(0, 8) + pad(Math.min(+date.slice(8), last.getUTCDate())))
    }
    const choose = date => { closePopover(true); pick(date) }
    const go = (date, focus) => { at = clamp(date); draw(focus) }
    function draw(focus) {
      const month = at.slice(0, 7), size = months ? 12 : 1
      const step = (n, label, name) => iconButton(name, label, () => go(byMonth(at, n * size), 'step' + n), {'data-key': 'step' + n,
        disabled: n < 0 ? (months ? at.slice(0, 4) <= min.slice(0, 4) : month <= min.slice(0, 7)) : months ? at.slice(0, 4) >= max.slice(0, 4) : month >= max.slice(0, 7)})
      const title = h('button', {type: 'button', class: 'hm-b', 'data-key': 'title', 'aria-label': months ? 'Back to days' : 'Choose month and year', onclick: () => { months = !months; draw('title') }},
        months ? at.slice(0, 4) : pretty(at, {month: 'long', year: 'numeric'}))
      const head = h('div', {class: 'hm-line'}, step(-1, months ? 'Previous year' : 'Previous month', 'chevron-left'), title, step(1, months ? 'Next year' : 'Next month', 'chevron-right'))
      let grid
      if (months) grid = h('div', {class: 'hm-months'}, Array.from({length: 12}, (_, i) => {
        const m = at.slice(0, 5) + pad(i + 1)
        return h('button', {type: 'button', 'aria-pressed': String(m === value.slice(0, 7)), disabled: m < min.slice(0, 7) || m > max.slice(0, 7),
          onclick: () => { months = false; go(byMonth(at, i + 1 - +at.slice(5, 7)), 'day') }}, pretty(m + '-01', {month: 'short'}))
      }))
      else {
        const lead = (new Date(month + '-01T12:00:00Z').getUTCDay() + 6) % 7
        const end = new Date(month + '-01T12:00:00Z')
        end.setUTCMonth(end.getUTCMonth() + 1, 0)
        const now = Date.now()
        const days = Array.from({length: end.getUTCDate()}, (_, i) => month + '-' + pad(i + 1))
        const sums = marks ? days.map(d => summary(d, now)) : null, top = marks ? Math.max(3600000, ...sums.map(s => s.total)) : 0
        grid = h('div', {class: 'hm-days'}, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(d => h('span', {'aria-hidden': 'true'}, d)), days.map((d, i) => {
          const wrote = marks && journal.open && journal.entries[d]
          return h('button', {type: 'button', 'data-key': d === at ? 'day' : null, tabindex: d === at ? '0' : '-1', disabled: d < min || d > max, 'aria-pressed': String(d === value),
            class: d === dayOf() ? 'today' : '', style: i ? null : 'grid-column:' + (lead + 1),
            'aria-label': pretty(d, {weekday: 'long', month: 'long', day: 'numeric', year: 'numeric'}) + (marks && sums[i].total ? ', ' + short(sums[i].total) + ' focus' : '') + (wrote ? ', has a journal entry' : ''),
            onclick: () => choose(d)}, String(i + 1), wrote && h('i', {class: 'dot'}),
          marks && sums[i].total > 0 && h('span', {class: 'hm-wb'}, shares(sums[i].sum, top)))
        }))
      }
      const today = dayOf()
      el.replaceChildren(head, grid, h('div', {class: 'hm-line'}, today >= min && today <= max && button('Today', () => choose(today)), h('span', {class: 'hm-gap'}), button('Close', () => closePopover(true))))
      if (focus) (el.querySelector(`[data-key="${focus}"]:not(:disabled)`) || el.querySelector('[data-key=day]') || title).focus({preventScroll: true})
    }
    el.onkeydown = e => {
      e.stopPropagation()
      if (e.key === 'Escape') { e.preventDefault(); return closePopover(true) }
      const n = {ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7}[e.key]
      const page = {PageUp: -1, PageDown: 1}[e.key]
      if (months || !e.target.closest('.hm-days') || !(n || page)) return
      e.preventDefault()
      if (n && (at === '0001-01-01' && n < 0 || at === '9999-12-31' && n > 0)) return
      go(page ? byMonth(at, page * (e.shiftKey ? 12 : 1)) : shift(at, n), 'day')
    }
    draw()
    openPopover(anchor, el)
    draw('day')
  }
  function dateField(label, value, options) {
    const text = h('span')
    const field = {value}
    const el = h('button', {type: 'button', class: 'hm-datefield', 'aria-haspopup': 'dialog', 'aria-expanded': 'false'}, text, icon('calendar'))
    const show = () => {
      text.textContent = pretty(field.value, {month: 'short', day: 'numeric', ...(field.value.slice(0, 4) !== dayOf().slice(0, 4) && {year: 'numeric'})})
      el.setAttribute('aria-label', label + ', ' + pretty(field.value, {month: 'long', day: 'numeric', year: 'numeric'}))
    }
    el.onclick = () => openCalendar(el, {...options?.(), value: field.value, pick: d => { field.value = d; show(); field.onpick?.(d); el.focus({preventScroll: true}) }})
    show()
    return Object.assign(field, {el})
  }

  // ---------- saving ----------
  // Saving runs in the background. What could not be saved stays on screen and is tried again.
  function saveJournal() {
    clearTimeout(pending)
    if (!journal.open || !dirty) return
    dirty = false
    journal.save().then(ok => {
      if (!ok) {
        toast('The journal could not be saved. HARU keeps trying, but unsaved edits are lost when it locks.')
        if (dead || !journal.open) return
        dirty = true
        clearTimeout(pending)
        pending = setTimeout(saveJournal, 10000)
      }
      const status = root.querySelector('.hm-saved')
      if (status && (!ok || !dirty)) status.textContent = ok ? 'Saved' : 'Not saved'
    })
  }
  function touchJournal(delay) {
    dirty = true
    clearTimeout(pending)
    pending = setTimeout(saveJournal, delay)
  }
  const saveFocus = () => { focus.save().then(ok => { if (!ok) toast('Sessions are not saved yet. HARU keeps trying while Obsidian is open.') }) }
  const savePlans = () => { host.plans.save().then(ok => { if (!ok) toast('Goals and to-dos are not saved yet. HARU keeps trying while Obsidian is open.') }) }
  function lock() {
    if (!journal.open) return
    saveJournal()
    dirty = false
    journal.lock()
    tip.hidden = true
    render()
  }

  // ---------- focus actions ----------
  function start() {
    if (active()) return
    if (isNew()) return render()
    focus.data.sessions.unshift({start: Date.now(), end: null, category: chosen(), note: state.draft.trim(), breaks: []})
    saveFocus()
    state.draft = ''
    if (state.date !== dayOf()) setDate(dayOf())
    else render()
  }
  function togglePause() {
    const s = active()
    if (!s) return
    if (paused(s)) s.breaks.at(-1)[1] = Date.now()
    else s.breaks.push([Date.now(), null])
    saveFocus()
    render()
  }
  function stop() {
    const s = active()
    if (!s) return
    const now = Date.now()
    if (paused(s)) s.breaks.at(-1)[1] = now
    s.end = now
    saveFocus()
    state.immersive = false
    toast(short(metrics(s, now).focus) + ' of ' + kindName(kindOf(s)) + ' focus recorded')
    render()
  }
  function overlaps(from, to, except) {
    return focus.data.sessions.some(s => s !== except && !s.deleted && from < (s.end ?? Infinity) && to > s.start)
  }
  function trash(s) {
    s.deleted = Date.now()
    saveFocus()
    render()
  }
  function restore(s) {
    if (overlaps(s.start, s.end, s)) return toast('Another session already covers that time.')
    delete s.deleted
    saveFocus()
    render()
  }

  function setDate(date) {
    if (!/^\d{4}-/.test(date) || date < '0001-01-01') return
    saveJournal()
    state.date = date
    state.adding = null
    render()
  }

  // ---------- sidebar and date ----------
  function show(view) {
    saveJournal()
    if (view !== 'settings' && !state.cloud?.busy) state.cloud = null
    Object.assign(state, {typeText: '', typeColor: null, typeError: ''})
    state.view = view
    render()
    page.scrollTop = 0
    host.turned?.(view)
  }
  function openDay(date) {
    saveJournal()
    state.view = 'day'
    setDate(date)
    page.scrollTop = 0
    host.turned?.('day')
  }
  let feedbackButton
  function paintRail() {
    const item = (name, label, onclick, current) => h('button', {type: 'button', 'aria-label': label, 'data-label': label, 'aria-current': current ? 'page' : null, onclick}, icon(name))
    const views = list => h('div', null, list.map(([id, name, label]) => item(name, label, () => show(id), state.view === id)))
    rail.replaceChildren(
      views([['dashboard', 'layout-dashboard', 'Dashboard']]),
      views([['day', 'sun', 'Day'], ['years', 'history', 'Look back']]),
      h('div', null,
        journal.open ? item('lock-open', 'Lock journal', lock) : item('lock', 'Unlock journal', () => {
          if (state.view === 'dashboard' || state.view === 'settings') show('day')
          root.querySelector('.hm-gate input')?.focus()
        }),
        feedbackButton = item('message-square', 'Send feedback', openFeedback),
        item('settings', 'Settings', () => show('settings'), state.view === 'settings')))
  }

  // ---------- feedback ----------
  // What is typed lives in state, so closing the form, or the journal locking, does not lose it.
  let paintFeedback = () => {}
  function feedbackForm() {
    const form = state.feedback
    const text = h('textarea', {rows: '5', maxlength: '1000', placeholder: 'What is missing, or doesn\u2019t work?', 'aria-label': 'Your feedback', value: form.text})
    const error = h('p', {class: 'hm-error', role: 'alert'}), send = h('button', {type: 'submit', class: 'hm-b primary'})
    const paint = paintFeedback = () => {
      text.readOnly = form.busy
      send.disabled = form.busy || !form.text.trim()
      send.textContent = form.busy ? 'Sending' : 'Send'
      error.textContent = form.error
      if (text.value !== form.text) text.value = form.text
    }
    text.oninput = () => { form.text = text.value; form.error = ''; paint() }
    const el = h('form', {
      onsubmit: async e => {
        e.preventDefault()
        if (form.busy || !form.text.trim()) return
        Object.assign(form, {busy: true, error: ''})
        paint()
        const problem = await host.feedback(form.text.trim()).catch(() => 'Check your connection and try again.')
        form.busy = false
        if (dead) return
        if (!problem) {
          form.text = ''
          if (popover?.anchor === feedbackButton) closePopover(true)
          toast('Feedback sent. Thank you.')
        } else {
          form.error = 'Not sent. ' + problem
          if (!root.querySelector('.hm-feedback')) toast('Your feedback was not sent. The text is kept in the form.')
        }
        paintFeedback()
      }
    }, text, h('p', null, 'Sends only this text and your HARU version, never your journal or other records.'), error, h('div', {class: 'hm-line'}, h('span', {class: 'hm-gap'}), send))
    text.onkeydown = e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.isComposing) { e.preventDefault(); el.requestSubmit() } }
    paint()
    return el
  }
  function openFeedback() {
    if (popover?.anchor === feedbackButton) return closePopover(true)
    closePopover()
    const el = h('div', {class: 'hm-feedback pop', role: 'dialog', 'aria-label': 'Send feedback'}, h('h3', null, 'Send feedback'), feedbackForm())
    // The arrows and T change the day elsewhere in the app.
    el.onkeydown = e => { if (e.key !== 'Escape') e.stopPropagation() }
    // Beside the sidebar, not in the page, which scrolls.
    root.append(el)
    popover = {el, anchor: feedbackButton}
    feedbackButton.setAttribute('aria-expanded', 'true')
    el.querySelector('textarea').focus({preventScroll: true})
  }

  function dateBar() {
    const typed = h('input', {class: 'hm-typed', type: 'text', value: state.date, autocomplete: 'off', placeholder: 'YYYY-MM-DD', 'aria-label': 'Go to date, YYYY-MM-DD or YYYYMMDD', title: 'Type a date and press Enter'})
    typed.onfocus = () => typed.select()
    typed.onblur = () => { typed.value = state.date; typed.setCustomValidity('') }
    typed.oninput = () => typed.setCustomValidity('')
    typed.onkeydown = e => {
      if (e.isComposing) return
      if (e.key === 'Escape') return typed.blur()
      if (e.key !== 'Enter') return
      e.preventDefault()
      const m = typed.value.trim().match(/^(\d{4})(?:[-/.](\d{1,2})[-/.](\d{1,2})|(\d{2})(\d{2}))$/)
      if (m) {
        const target = [m[1], pad(m[2] || m[4]), pad(m[3] || m[5])].join('-')
        const d = new Date(target + 'T12:00:00Z')
        if (m[1] !== '0000' && Number.isFinite(+d) && d.toISOString().slice(0, 10) === target) return setDate(target)
      }
      typed.setCustomValidity('Enter a date like 2026-03-14 or 20260314.')
      typed.reportValidity()
    }
    return h('div', {class: 'hm-date'},
      h('h1', null, pretty(state.date, {month: 'long', day: 'numeric'}),
        h('span', null, pretty(state.date, {weekday: 'long'}) + ', ' + state.date.slice(0, 4))),
      h('div', {class: 'hm-nav'},
        state.date !== dayOf() && button('Today', () => setDate(dayOf())),
        iconButton('chevron-left', 'Previous day', () => setDate(shift(state.date, -1))),
        typed,
        iconButton('calendar', 'Choose a date', e => openCalendar(e.currentTarget, {value: state.date, marks: true, pick: setDate}), {'aria-haspopup': 'dialog', 'aria-expanded': 'false'}),
        iconButton('chevron-right', 'Next day', () => setDate(shift(state.date, 1)))))
  }

  function week() {
    const now = Date.now()
    const monday = shift(state.date, -((new Date(state.date + 'T12:00:00Z').getUTCDay() + 6) % 7))
    const days = Array.from({length: 7}, (_, i) => shift(monday, i))
    const sums = days.map(d => summary(d, now))
    const top = Math.max(3600000, ...sums.map(s => s.total))
    return h('div', {class: 'hm-week', role: 'group', 'aria-label': 'This week'}, days.map((d, i) => {
      const wrote = journal.open && journal.entries[d]
      const el = h('button', {
        type: 'button', 'aria-current': d === state.date ? 'date' : null, class: d === dayOf() ? 'today' : '', onclick: () => setDate(d),
        'aria-label': pretty(d, {weekday: 'long', month: 'long', day: 'numeric'}) + ', ' + short(sums[i].total) + ' focus' + (wrote ? ', has a journal entry' : '')
      },
      h('span', {class: 'hm-wd'}, pretty(d, {weekday: 'short'})),
      h('span', {class: 'hm-wn'}, String(+d.slice(8)), wrote && h('i')),
      h('span', {class: 'hm-wb'}, shares(sums[i].sum, top)))
      hover(el, () => [short(sums[i].total) + ' focus', ...allKinds().filter(k => sums[i].sum[k.id]).map(k => k.name + ' ' + short(sums[i].sum[k.id])), ...(wrote ? ['Journal entry'] : [])])
      return el
    }))
  }

  // The signature element: the day itself, midnight to midnight, with every session where it happened.
  function ribbon() {
    const [lo, hi] = bounds(state.date), span = hi - lo
    const at = t => Math.min(100, Math.max(0, (t - lo) / span * 100))
    const track = h('div', {class: 'hm-track'}), allDay = h('div', {class: 'hm-allday'})
    const addAt = e => {
      if (e.target !== track && !e.target.classList.contains('hm-event')) return
      const box = track.getBoundingClientRect()
      const t = lo + Math.floor((e.clientX - box.left) / box.width * span / 900000) * 900000
      if (t >= Date.now()) return
      state.adding = {from: time(t), to: time(Math.min(t + 3600000, Date.now(), hi - 60000))}
      render()
      root.querySelector('.hm-manual textarea')?.focus()
    }
    track.onclick = addAt
    const paint = now => {
      const info = summary(state.date, now)
      // Calendar events lie behind the sessions as pale bands, a little taller, so both stay readable.
      const events = calendar.events(state.date, lo, hi), timed = events.filter(e => !e.allDay)
      const when = e => e.allDay ? 'All day' : (e.start < lo ? pretty(dayOf(e.start), {month: 'short', day: 'numeric'}) + ', ' : '') + time(e.start) + ' – ' + (e.end > hi ? pretty(dayOf(e.end), {month: 'short', day: 'numeric'}) + ', ' : '') + time(e.end)
      const about = e => [h('b', null, e.title), h('span', null, when(e)), e.location && h('span', null, e.location), h('span', {class: 'from'}, h('i', {style: 'background:' + e.calendar.color}), e.calendar.name)].filter(Boolean)
      allDay.replaceChildren(...events.filter(e => e.allDay).map(e => {
        const el = h('span', {style: '--c:' + e.calendar.color}, e.title)
        hover(el, () => about(e))
        return el
      }))
      track.replaceChildren(...timed.map(e => {
        const el = h('div', {class: 'hm-event', role: 'img', 'aria-label': `${e.title}, ${when(e)}, ${e.calendar.name}`, style: `--c:${e.calendar.color};left:${at(e.start)}%;width:${at(e.end) - at(e.start)}%`})
        // Events that overlap share one note, since only the top one can be pointed at.
        hover(el, () => [e, ...timed.filter(o => o !== e && o.start < e.end && o.end > e.start)].flatMap(about))
        return el
      }))
      for (const {s} of info.rows) {
        const end = s.end ?? now
        track.append(h('i', {class: 'hm-thread', style: `${tint(kindOf(s))};left:${at(s.start)}%;width:${at(end) - at(s.start)}%`}))
        stretches(s, now).forEach(([a, b], i) => {
          if (a >= hi) return
          const el = h('button', {
            type: 'button', class: 'hm-block' + (s.end == null ? ' live' : ''), style: `${tint(kindOf(s))};left:${at(a)}%;width:${at(b) - at(a)}%`,
            tabindex: i ? '-1' : null, 'aria-label': `${nameOf(s)}, ${time(s.start)} to ${s.end == null ? 'now' : time(end)}`,
            onclick: () => {
              const card = root.querySelector(`[data-session="${s.start}"]`)
              card?.scrollIntoView({block: 'nearest', behavior: 'smooth'})
              card?.classList.add('flash')
              setTimeout(() => card?.classList.remove('flash'), 900)
            }
          })
          hover(el, () => [nameOf(s), `${time(s.start)} – ${s.end == null ? 'now' : time(end)}`, `${kindName(kindOf(s))}, ${short(metrics(s, Date.now()).focus)} focus`])
          track.append(el)
        })
      }
      if (now >= lo && now < hi) track.append(h('i', {class: 'hm-now', style: `left:${at(now)}%`}))
    }
    let stamp = null
    live.push(now => {
      const next = (active() || state.date === dayOf() ? Math.floor(now / 15000) : Math.floor(now / 600000)) + '/' + calendar.version
      if (next !== stamp && !track.matches(':hover')) { stamp = next; paint(now) }
    })
    return h('section', {class: 'hm-ribbon', 'aria-label': 'Sessions across the day'}, allDay, track,
      h('div', {class: 'hm-hours', 'aria-hidden': 'true'}, [0, 3, 6, 9, 12, 15, 18, 21, 24].map(n => h('span', {class: n % 6 ? 'minor' : '', style: `left:${n / 24 * 100}%`}, pad(n)))))
  }

  // ---------- journal ----------
  function gate(where) {
    const setup = !journal.exists()
    const pin = label => h('input', {type: 'password', inputmode: 'numeric', autocomplete: 'off', placeholder: label, 'aria-label': label, maxlength: '32'})
    const first = pin(setup ? 'PIN, 6–32 digits' : 'PIN'), second = setup && pin('Repeat PIN')
    const error = h('p', {class: 'hm-error', role: 'alert'})
    const go = h('button', {type: 'submit', class: 'hm-b primary'}, setup ? 'Create journal' : 'Unlock')
    const form = h('form', {class: 'hm-gate'}, icon('lock'),
      h('h2', null, setup ? 'Choose a PIN for your journal' : 'Journal locked'),
      h('p', null, setup ? 'Entries are encrypted with it. A forgotten PIN cannot be recovered.' : where),
      setup && h('p', null, 'Already use HARU on another device? Let this vault finish syncing first, and unlock with that PIN.'),
      h('div', {class: 'hm-line'}, first, second, go), error)
    form.onsubmit = async e => {
      e.preventDefault()
      if (go.disabled) return
      if (!/^\d{6,32}$/.test(first.value)) { error.textContent = 'Enter 6–32 digits.'; return }
      if (setup && first.value !== second.value) { error.textContent = 'The PINs do not match.'; return }
      go.disabled = true
      error.textContent = ''
      const label = go.textContent
      go.textContent = setup ? 'Creating…' : 'Unlocking…'
      unlocking = true
      const ok = setup ? await journal.create(first.value) : await journal.unlock(first.value)
      unlocking = false
      go.textContent = label
      if (dead || !form.isConnected) { journal.lock(); return }
      go.disabled = false
      if (ok) {
        state.last = Date.now()
        render()
        // On a phone this would open the keyboard, even just to read.
        if (!onPhone()) root.querySelector('.hm-write textarea')?.focus({preventScroll: true})
      } else {
        error.textContent = setup ? 'The journal could not be created. Check file access.' : 'Wrong PIN, or the journal file is unreadable.'
        first.value = ''
        first.focus()
      }
    }
    return form
  }

  function planRow(plan, readOnly) {
    const today = dayOf(), goal = plan.kind === 'Goal'
    const set = value => {
      plan.result = plan.result === value ? null : value
      savePlans()
      render()
    }
    const label = d => pretty(d, {month: 'short', day: 'numeric', ...(d.slice(0, 4) !== today.slice(0, 4) && {year: 'numeric'})})
    const bits = []
    if (plan.result === 'yes') bits.push(goal ? 'Achieved' : 'Done')
    if (plan.result === 'no') bits.push(goal ? 'Not achieved' : 'Not done')
    if (!plan.result && plan.due < today) bits.push('Overdue')
    if (plan.due !== state.date) bits.push('due ' + label(plan.due))
    else if (plan.created !== state.date) bits.push('set ' + label(plan.created))
    const text = bits.join(', ')
    const copy = h('div', {class: 'hm-copy'}, h('span', null, plan.text), text && h('small', {class: !plan.result && plan.due < today ? 'late' : ''}, text[0].toUpperCase() + text.slice(1)))
    const mark = plan.result === 'yes' ? 'check' : plan.result === 'no' ? 'x' : null
    if (readOnly) return h('li', {class: 'hm-plan ' + (plan.result || '')}, h('span', {class: 'hm-check'}, mark && icon(mark)), copy)
    return h('li', {class: 'hm-plan ' + (plan.result || '')},
      h('button', {type: 'button', class: 'hm-check', 'aria-pressed': String(plan.result === 'yes'), 'aria-label': (goal ? 'Achieved: ' : 'Done: ') + plan.text, onclick: () => set('yes')}, mark && icon(mark)),
      copy,
      h('div', {class: 'hm-acts'},
        plan.due !== state.date && iconButton('corner-up-right', 'Go to due date', () => openDay(plan.due)),
        iconButton('x', goal ? 'Not achieved' : 'Not done', () => set('no'), {'aria-pressed': String(plan.result === 'no')}),
        iconButton('trash-2', 'Delete', () => {
          const all = plans(), i = all.indexOf(plan)
          all.splice(i, 1)
          savePlans()
          toast((goal ? 'Goal' : 'To-do') + ' deleted', () => {
            plans().splice(i, 0, plan)
            savePlans()
            render()
          })
          render()
        })))
  }
  const plansFor = (date, carry) => plans().filter(p => p.due === date || p.created === date ||
    (carry && date === dayOf() && !p.result && (p.due < date || p.kind === 'Goal' && p.created < date))).sort((a, b) => a.due.localeCompare(b.due))

  function composer() {
    const today = dayOf(), fallback = state.date > today ? state.date : today
    const text = h('input', {type: 'text', maxlength: '300', value: state.planText, placeholder: state.planKind === 'Goal' ? 'Add a goal' : 'Add a to-do', 'aria-label': 'Add a ' + state.planKind.toLowerCase()})
    text.oninput = () => { state.planText = text.value }
    const due = dateField('Due date', state.planDue && state.planDue >= today ? state.planDue : fallback, () => ({min: dayOf()}))
    due.onpick = d => { state.planDue = d }
    const refocus = () => root.querySelector('.hm-compose input')?.focus()
    return h('form', {class: 'hm-compose', onsubmit: e => {
      e.preventDefault()
      const value = text.value.trim()
      if (!value) return text.focus()
      const today = dayOf()
      if (due.value < today) due.value = today
      plans().push({kind: state.planKind, text: value, created: today, due: due.value, result: null})
      state.planText = ''
      state.planDue = null
      savePlans()
      if (state.date !== today && state.date !== due.value) setDate(due.value)
      else render()
      refocus()
    }},
    text,
    segmented('Kind', [['To-do', 'To-do'], ['Goal', 'Goal']], state.planKind, k => { state.planKind = k; render(); refocus() }),
    h('div', {class: 'hm-due'}, 'Due', due.el),
    h('button', {type: 'submit', class: 'hm-b'}, 'Add'))
  }

  const planLists = (date, readOnly) => ['Goal', 'To-do'].map(kind => {
    const items = plansFor(date, !readOnly).filter(p => p.kind === kind)
    return items.length > 0 && h('div', {class: 'hm-plans'}, h('h3', null, kind === 'Goal' ? 'Goals' : 'To-dos'), h('ul', null, items.map(p => planRow(p, readOnly))))
  })

  function otherYears() {
    const found = new Set()
    const add = d => { if (d !== state.date && d.slice(4) === state.date.slice(4)) found.add(d) }
    for (const p of plans()) { add(p.created); add(p.due) }
    if (journal.open) {
      Object.keys(journal.entries).forEach(add)
    }
    for (const s of focus.data.sessions) if (!s.deleted) add(dayOf(s.start))
    return [...found].sort().reverse()
  }

  function journalPane() {
    const pane = h('section', {class: 'hm-journal', 'aria-label': 'Journal'})
    const date = state.date
    const writing = h('div', {class: 'hm-writing'})
    pane.append(h('div', {class: 'hm-lists'}, ...planLists(date).filter(Boolean), composer()), writing)
    if (!journal.open) {
      writing.append(gate('Goals, to-dos and the timer keep working.'))
      return pane
    }
    const area = h('textarea', {placeholder: 'What would you like to remember?', 'aria-label': 'Journal entry', spellcheck: 'false', value: journal.entries[date] || ''})
    const grow = h('div', {class: 'hm-write'}, area)
    const mirror = () => { grow.dataset.text = area.value + '\n' }
    mirror()
    const saved = h('small', {class: 'hm-saved', role: 'status'}, area.value ? 'Saved' : '')
    // An edit from another device lands in the open entry too, but never in the middle of composing a letter.
    let shown = area.value, composing = false, other = null
    const settleEntry = () => {
      if (composing || other === null || !journal.open) return
      const next = journal.entries[date] || '', at = area.selectionStart
      other = null
      shown = next
      if (next === area.value) return
      area.value = next
      area.setSelectionRange(at, at)
      mirror()
    }
    syncEntry = () => {
      const now = journal.entries?.[date] || ''
      if (now !== shown) { other = now; settleEntry() }
    }
    area.addEventListener('compositionstart', () => { composing = true })
    area.addEventListener('compositionend', () => { composing = false; settleEntry() })
    area.oninput = () => {
      if (!journal.open) return
      mirror()
      const text = other === null ? area.value : mergeText(shown, area.value, other)
      if (text.trim()) journal.entries[date] = text
      else delete journal.entries[date]
      if (other === null) shown = journal.entries[date] || ''
      saved.textContent = 'Saving…'
      touchJournal(400)
    }
    const years = otherYears()
    writing.append(h('div', {class: 'hm-entry'}, h('h3', null, 'Entry', saved), grow))
    if (years.length) writing.append(h('button', {type: 'button', class: 'hm-back', onclick: () => show('years')},
      h('b', null, 'This day in ' + years.map(y => y.slice(0, 4)).slice(0, 4).join(', ')),
      h('span', null, journal.entries[years.find(y => journal.entries[y])] || 'Focus sessions only')))
    return pane
  }

  // ---------- timer and sessions ----------
  function timer() {
    const s = active()
    const card = h('section', {class: 'hm-timer', 'aria-label': 'Focus timer'})
    if (s) {
      const t = h('div', {class: 'hm-clock'}), rest = h('span')
      live.push(now => {
        const m = metrics(s, now)
        t.textContent = clock(m.focus)
        rest.textContent = 'Break ' + clock(m.rest)
      })
      card.classList.add('running')
      card.setAttribute('style', tint(kindOf(s)))
      card.append(
        h('div', {class: 'hm-line'}, h('span', {class: 'hm-state'}, dot(kindOf(s), paused(s) ? 'rest' : ''), paused(s) ? 'On break' : kindName(kindOf(s))), h('span', {class: 'hm-gap'}), rest,
          iconButton('maximize-2', 'Session mode', () => { state.immersive = true; render() })),
        t, h('p', null, nameOf(s)),
        h('div', {class: 'hm-line'}, button(paused(s) ? 'Resume' : 'Pause', togglePause), button('Stop', stop, 'primary')))
      return card
    }
    const note = h('input', {type: 'text', maxlength: '500', value: state.draft, placeholder: 'What are you working on?', 'aria-label': 'What are you working on?'})
    note.oninput = () => { state.draft = note.value }
    card.append(
      h('div', {class: 'hm-line'}, kindPicker(chosen(), k => { state.kind = k; render() }), h('span', {class: 'hm-gap'}),
        iconButton('maximize-2', 'Session mode', () => { state.immersive = true; render() })),
      h('div', {class: 'hm-clock idle'}, '00:00:00'),
      h('form', {class: 'hm-line', onsubmit: e => { e.preventDefault(); start() }}, note, h('button', {type: 'submit', class: 'hm-b primary'}, 'Start')))
    return card
  }

  function goalLine() {
    const date = state.date
    const show = () => focus.data.goals[date] ? clock(focus.data.goals[date] * 60000).slice(0, 5) : ''
    const input = h('input', {type: 'text', value: show(), placeholder: 'HH:MM', 'aria-label': 'Focus goal, in hours or HH:MM'})
    input.onkeydown = e => { if (e.key === 'Enter') input.blur() }
    input.onchange = () => {
      const v = input.value.trim(), m = v.match(/^(\d{1,2}):([0-5]\d)$/)
      const n = m ? +m[1] * 60 + +m[2] : /^\d{1,2}(\.\d+)?$/.test(v) ? Math.round(v * 60) : v ? NaN : 0
      if (n >= 0 && n <= 1440) {
        focus.data.goals[date] = n
        saveFocus()
        tick()
      } else toast('Enter up to 24 hours, such as 2 or 02:30.')
      input.value = show()
    }
    const text = h('span'), bar = h('div', {class: 'hm-meter'})
    live.push(now => {
      const info = summary(date, now)
      text.textContent = info.goal ? `${short(info.total)} of ${short(info.goal)}, ${info.percent}%` : 'Not set'
      bar.replaceChildren(...info.goal ? shares(info.sum, Math.max(info.goal, info.total)).filter(Boolean) : [])
    })
    return h('div', {class: 'hm-goal'}, h('div', {class: 'hm-line'}, h('label', null, 'Focus goal', input), h('span', {class: 'hm-gap'}), text), bar)
  }

  function manual() {
    const now = Date.now(), pre = state.adding
    const kind = {value: chosen()}
    const field = (label, type, value, more) => {
      const input = h('input', {type, value, required: true, ...more})
      return [h('label', null, label, input), input]
    }
    const early = !pre.from && state.date === dayOf() && dayOf(now - 3600000) !== dayOf()
    const date = dateField('Date', early ? dayOf(now - 3600000) : state.date, () => ({max: dayOf(), marks: true}))
    const dl = h('div', {class: 'hm-field'}, 'Date', date.el)
    const [fl, from] = field('Start', 'time', pre.from || time(now - 3600000))
    const [tl, to] = field('End', 'time', pre.to || time(now))
    const note = h('textarea', {rows: '2', placeholder: 'What did you work on?', 'aria-label': 'Session note'})
    const error = h('p', {class: 'hm-error', role: 'alert'})
    const pickBox = h('div')
    const pick = k => { kind.value = k; pickBox.replaceChildren(kindPicker(k, pick)) }
    pick(kind.value)
    return h('form', {class: 'hm-manual', onsubmit: e => {
      e.preventDefault()
      const a = new Date(date.value + 'T' + from.value), b = new Date(date.value + 'T' + to.value)
      if (to.value < from.value) b.setDate(b.getDate() + 1)
      if (time(+a) !== from.value || time(+b) !== to.value) { error.textContent = 'That time does not exist on this date.'; return }
      if (!(a < b && b <= Date.now())) { error.textContent = 'Choose a time range that has already ended.'; return }
      if (overlaps(+a, +b)) { error.textContent = 'This overlaps another session.'; return }
      const entry = {start: +a, end: +b, note: note.value.trim(), category: kind.value, breaks: [], manual: true}
      const all = focus.data.sessions
      all.push(entry)
      all.sort((x, y) => y.start - x.start)
      saveFocus()
      state.adding = null
      setDate(date.value)
    }}, dl, fl, tl, h('div', {class: 'wide'}, pickBox), note, h('small', {class: 'wide'}, 'An end time earlier than the start means the next day.'), error,
    h('div', {class: 'hm-line wide'}, h('span', {class: 'hm-gap'}), button('Cancel', () => { state.adding = null; render() }), h('button', {type: 'submit', class: 'hm-b primary'}, 'Save session')))
  }

  function sessionCard(s) {
    const id = s.start, draft = state.edits.get(id), current = s.end == null
    const card = h('li', {class: 'hm-session', 'data-session': id})
    if (draft) {
      card.classList.add('editing')
      const area = h('textarea', {rows: '3', value: draft.note, 'aria-label': 'Session note'})
      area.oninput = () => { draft.note = area.value }
      card.append(kindPicker(draft.kind, k => { draft.kind = k; render() }), area,
        h('div', {class: 'hm-line'}, h('span', {class: 'hm-gap'}), button('Cancel', () => { state.edits.delete(id); render() }),
          button('Save', () => {
            s.note = draft.note.trim()
            s.category = draft.kind
            saveFocus()
            state.edits.delete(id)
            render()
          }, 'primary')))
      return card
    }
    const meta = h('small')
    live.push(now => {
      const m = metrics(s, now)
      meta.textContent = `${time(s.start)} – ${current ? 'now' : (dayOf(s.end) !== dayOf(s.start) ? '+1 ' : '') + time(s.end)}, ${short(m.focus)} focus` + (m.rest >= 60000 ? `, ${short(m.rest)} break` : '') + (s.manual ? ', added by hand' : '')
    })
    card.append(h('i', {class: 'hm-dot', style: tint(kindOf(s)), title: kindName(kindOf(s))}), h('div', {class: 'hm-copy'}, h('span', null, nameOf(s)), meta),
      h('div', {class: 'hm-acts'},
        iconButton('pencil', 'Edit session', () => { state.edits.set(id, {note: s.note || '', kind: kindOf(s)}); render(); root.querySelector(`[data-session="${id}"] textarea`)?.focus() }),
        !current && iconButton('trash-2', 'Move to trash', () => trash(s))))
    return card
  }

  function sessions() {
    const gone = focus.data.sessions.filter(s => s.deleted).sort((a, b) => b.deleted - a.deleted)
    const pane = h('section', {class: 'hm-sessions', 'aria-label': 'Sessions'})
    if (state.trash) {
      pane.append(h('div', {class: 'hm-line'}, h('h3', null, 'Trash'), h('span', {class: 'hm-gap'}), button('Back to sessions', () => { state.trash = false; render() })),
        gone.length ? h('p', {class: 'hm-empty'}, 'Restore a session, or delete it forever.') : h('p', {class: 'hm-empty'}, 'Trash is empty. Sessions you delete wait here until you remove them for good.'),
        h('ul', null, gone.map(s => h('li', {class: 'hm-session'}, dot(kindOf(s)),
          h('div', {class: 'hm-copy'}, h('span', null, nameOf(s)), h('small', null, `${pretty(dayOf(s.start), {month: 'short', day: 'numeric', year: 'numeric'})}, ${time(s.start)} – ${time(s.end)}`)),
          button('Restore', () => restore(s)),
          button('Delete forever', e => {
            const b = e.currentTarget
            if (!b.dataset.sure) { b.dataset.sure = '1'; b.textContent = 'Confirm delete'; return }
            const all = focus.data.sessions, i = all.indexOf(s)
            all.splice(i, 1)
            saveFocus()
            render()
          }, 'danger')))))
      return pane
    }
    const rows = summary(state.date).rows
    pane.append(goalLine(), h('div', {class: 'hm-line'}, h('h3', null, 'Sessions'), h('span', {class: 'hm-gap'}),
      h('button', {type: 'button', class: 'hm-b', 'aria-label': `Open trash, ${gone.length} sessions`, onclick: () => { state.trash = true; render() }}, icon('trash-2'), 'Trash', gone.length > 0 && h('b', null, String(gone.length))),
      !state.adding && state.date <= dayOf() && button('Add session', () => { state.adding = {}; render() })))
    if (state.adding) pane.append(manual())
    pane.append(rows.length ? h('ul', null, rows.map(r => sessionCard(r.s)))
      : h('p', {class: 'hm-empty'}, state.date > dayOf() ? 'This day has not started yet.' : 'No sessions on this day. Start the timer, or add one you already did.'))
    return pane
  }

  // ---------- dashboard ----------
  function trendPoints(n, end, now) {
    return Array.from({length: n}, (_, i) => {
      const date = shift(end, i - n + 1), info = summary(date, now)
      return {date, label: n === 7 ? pretty(date, {weekday: 'short'}) + ' ' + +date.slice(8) : +date.slice(5, 7) + '/' + +date.slice(8),
        title: pretty(date, {weekday: 'short', month: 'short', day: 'numeric'}), ...info.sum, total: info.total, goal: info.goal}
    })
  }
  function smooth(pts) {
    const slope = pts.slice(1).map(([x, y], i) => (y - pts[i][1]) / (x - pts[i][0] || 1))
    const tan = pts.map((_, i) => {
      const a = slope[i - 1], b = slope[i]
      return i === 0 ? b || 0 : i === pts.length - 1 ? a || 0 : a * b > 0 ? 2 * a * b / (a + b) : 0
    })
    return pts.map(([x, y], i) => {
      if (!i) return `M${x} ${y}`
      const [a, b] = pts[i - 1], d = (x - a) / 3
      return `C${a + d} ${b + d * tan[i - 1]} ${x - d} ${y - d * tan[i]} ${x} ${y}`
    }).join(' ')
  }
  function drawTrend(box, pts, kinds, mean, pick) {
    const w = box.clientWidth, ht = box.clientHeight
    if (!w || !ht) return
    box.replaceChildren()
    const el = svg(box, 'svg', {width: w, height: ht, role: 'img', 'aria-label': 'Focus time. ' + pts.map(p => p.title + ': ' + kinds.map(k => kindName(k) + ' ' + short(p[k])).join(', ')).join('. ')})
    const unit = 3600000
    const lines = state.chart === 'lines'
    const peak = Math.max(...pts.map(p => (lines ? Math.max(...kinds.map(k => p[k])) : kinds.reduce((t, k) => t + p[k], 0)) / unit))
    const step = [1, 2, 3, 5, 10, 20].find(n => peak / n <= 3) || 40
    const top = Math.max(1, Math.ceil(peak / step)) * step
    const L = 36, B = ht - 28, T = 12, cell = (w - L) / pts.length
    const x = i => L + cell * (i + .5), y = v => B - (B - T) * v / top
    for (let v = 0; v <= top; v += step) {
      svg(el, 'line', {x1: L, x2: w, y1: y(v), y2: y(v), class: v ? 'grid' : 'axis'})
      svg(el, 'text', {x: L - 8, y: y(v) + 4, 'text-anchor': 'end'}, v + 'h')
    }
    const every = Math.ceil(52 / cell)
    pts.forEach((p, i) => { if ((pts.length - 1 - i) % every === 0) svg(el, 'text', w - x(i) < 22 ? {x: w, y: ht - 8, 'text-anchor': 'end'} : {x: x(i), y: ht - 8, 'text-anchor': 'middle'}, p.label) })
    if (lines) {
      for (const k of kinds) {
        svg(el, 'path', {d: smooth(pts.map((p, i) => [x(i), y(p[k] / unit)])), fill: 'none', stroke: ink(k), 'stroke-width': 2, 'stroke-linecap': 'round', ...(dashes(k) && {'stroke-dasharray': dashes(k)})})
        if (pts.length < 12) pts.forEach((p, i) => svg(el, 'circle', {cx: x(i), cy: y(p[k] / unit), r: 4, fill: ink(k), class: 'ring'}))
      }
    } else {
      const bw = Math.min(38, cell * .62)
      pts.forEach((p, i) => {
        const shown = kinds.filter(k => p[k] > 0)
        let base = B
        shown.forEach((k, n) => {
          const last = n === shown.length - 1, full = (B - T) * p[k] / unit / top
          const tall = Math.max(1, full - (n ? 2 : 0)), low = base - (n ? 2 : 0), r = last ? Math.min(6, tall, bw / 3) : 0, a = x(i) - bw / 2
          svg(el, 'path', {fill: ink(k), d: `M${a} ${low}V${low - tall + r}q0 ${-r} ${r} ${-r}h${bw - 2 * r}q${r} 0 ${r} ${r}V${low}Z`})
          base -= full
        })
      })
    }
    if (mean && !lines) svg(el, 'line', {x1: L, x2: w, y1: y(mean / unit), y2: y(mean / unit), class: 'mean'})
    pts.forEach((p, i) => {
      const hit = svg(el, 'rect', {x: x(i) - cell / 2, y: T, width: cell, height: B - T, class: 'hit'})
      hover(hit, () => [p.title, ...kinds.map(k => kindName(k) + ' ' + short(p[k]))])
      hit.style.cursor = 'pointer'
      hit.addEventListener('click', () => pick(p))
    })
  }
  // Always seven weekdays by the whole day, so its shape stays the same and the period only changes what is averaged.
  function heatmap(days, kinds, now) {
    const from = bounds(days[0])[0], to = bounds(days.at(-1))[1], cells = Array.from({length: 7}, () => Array(24).fill(0)), seen = Array(7).fill(0)
    const weekday = d => (new Date(d + 'T12:00:00Z').getUTCDay() + 6) % 7
    for (const d of days) seen[weekday(d)]++
    for (const s of focus.data.sessions) {
      if (s.deleted || s.start >= to || (s.end ?? now) <= from || !kinds.includes(kindOf(s))) continue
      for (let [a, b] of stretches(s, now)) while (a < b) {
        const next = Math.min(b, new Date(a).setMinutes(60, 0, 0))
        if (a >= from && a < to) cells[weekday(dayOf(a))][new Date(a).getHours()] += next - a
        a = next
      }
    }
    const names = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'], step = onPhone() ? 2 : 1
    // A phone shows two hours in one square, so the squares are large enough to see and tap.
    const mean = cells.map((row, d) => Array.from({length: 24 / step}, (_, i) => row.slice(i * step, (i + 1) * step).reduce((a, b) => a + b, 0) / seen[d]))
    const top = Math.max(...mean.flat()), hours = Array.from({length: 24}, (_, i) => cells.reduce((t, row) => t + row[i], 0)), best = hours.indexOf(Math.max(...hours))
    const color = kinds.length === 1 ? ink(kinds[0]) : 'var(--hm-ink)', level = n => `background:color-mix(in srgb, ${color} ${[0, 18, 40, 64, 90][n]}%, var(--hm-bg))`
    const hour = i => pad(i) + ':00'
    return h('section', {class: 'rhythm'}, h('h2', null, 'When you focus'),
      h('p', null, top ? `Usually between ${hour(best)} and ${hour((best + 1) % 24)}.` : 'No focus in this period.'),
      h('div', {class: 'hm-heat', role: 'img', 'aria-label': 'Average focus by weekday and hour'},
        mean.map((row, d) => [h('span', null, names[d].slice(0, 3)), row.map((v, i) => {
          const el = h('i', v > 0 && {style: level(Math.max(1, Math.ceil(v / top * 4)))})
          hover(el, () => [v > 0 ? short(v) + (seen[d] > 1 ? ' on average' : ' focus') : 'No focus', `${names[d]}, ${hour(i * step)} – ${hour((i + 1) * step)}`])
          return el
        })]).flat(2),
        h('span'), [0, 6, 12, 18].map(n => h('span', {class: 'hour'}, pad(n)))),
      h('p', {class: 'hm-scale', 'aria-hidden': 'true'}, 'Less', h('i'), [1, 2, 3, 4].map(n => h('i', {style: level(n)})), 'More'))
  }
  // Focus Rate: focus minutes minus break minutes, rounded down. It sets the order; the time is what is shown.
  const focusRate = s => {
    const m = metrics(s, s.end)
    return Math.floor((m.focus - m.rest) / 60000)
  }
  function ranking(from, to, kinds) {
    const best = focus.data.sessions.filter(s => !s.deleted && s.end != null && s.start >= from && s.start < to && kinds.includes(kindOf(s)))
      .map(s => ({s, m: metrics(s, s.end), rate: focusRate(s)})).sort((a, b) => b.rate - a.rate || b.m.focus - a.m.focus || b.s.start - a.s.start).slice(0, 5)
    return h('section', {class: 'rank'}, h('h2', null, 'Top sessions'), h('p', null, 'Longest focus first, with breaks counted against it.'),
      best.length ? h('ol', {class: 'hm-rank'}, best.map(({s, m}, i) => h('li', null, h('button', {type: 'button', onclick: () => openDay(dayOf(s.start))},
        h('b', null, String(i + 1)),
        h('span', {class: 'hm-copy'}, h('span', null, nameOf(s)), h('small', null, dot(kindOf(s)), pretty(dayOf(s.start), {weekday: 'short', month: 'short', day: 'numeric'}) + (m.rest >= 60000 ? `, ${short(m.rest)} break` : ', no break'))),
        h('strong', null, short(m.focus))))))
        : h('p', {class: 'hm-empty'}, 'No finished sessions in this period.'))
  }
  function planBoard() {
    const today = dayOf(), soon = shift(today, 7)
    const open = plans().filter(p => !p.result).sort((a, b) => a.due.localeCompare(b.due))
    const goals = open.filter(p => p.kind === 'Goal'), todos = open.filter(p => p.kind === 'To-do' && p.due <= soon), late = todos.filter(p => p.due < today).length
    const list = (title, note, items, none) => h('section', null, h('h2', null, title), items.length > 0 && note && h('p', null, note),
      items.length > 0 ? h('ul', null, items.map(p => planRow(p))) : h('p', {class: 'hm-empty'}, none))
    return h('div', {class: 'plans'},
      list('Next 7 days', [late && late + ' overdue', todos.length - late && todos.length - late + ' coming up'].filter(Boolean).join(', '), todos, 'No to-dos due in the next 7 days.'),
      list('Open goals', '', goals, 'No open goals. Add one from the Day view.'))
  }
  // Current run and longest run of days with focus. Today counts once it has focus, so the run survives the morning.
  function streaks(today) {
    const days = [...new Set(focus.data.sessions.filter(s => !s.deleted).map(s => dayOf(s.start)))].sort(), has = new Set(days)
    let now = 0, best = 0, run = 0
    days.forEach((d, i) => { run = i && shift(days[i - 1], 1) === d ? run + 1 : 1; best = Math.max(best, run) })
    for (let d = has.has(today) ? today : shift(today, -1); has.has(d); d = shift(d, -1)) now++
    return [now, best]
  }
  const movePeriod = by => {
    const end = shift(state.end || dayOf(), by * state.range)
    state.end = end >= dayOf() ? null : end
    render()
  }
  // 90 daily bars are too thin to read, so that period is drawn as weeks.
  function weeksOf(pts) {
    const out = []
    for (let end = pts.length; end > 0; end -= 7) {
      const part = pts.slice(Math.max(0, end - 7), end), first = part[0], last = part.at(-1), sum = k => part.reduce((t, p) => t + p[k], 0)
      out.unshift({...last, label: +last.date.slice(5, 7) + '/' + +last.date.slice(8), title: `${first.title.slice(5)} to ${last.title.slice(5)}`, ...Object.fromEntries(allKinds().map(k => [k.id, sum(k.id)])), week: true})
    }
    return out
  }
  function dashboard() {
    const now = Date.now(), today = dayOf(), n = state.range, end = state.end || today
    const pts = trendPoints(n, end, now), before = trendPoints(n, shift(end, -n), now), bars = n === 90 ? weeksOf(pts) : pts, unit = n === 90 ? 'week' : 'day'
    const sum = (list, k) => list.reduce((t, p) => t + p[k], 0)
    // Deleted types show only in periods that have their sessions.
    const known = allKinds().filter(k => !k.gone || sum(pts, k.id)).map(k => k.id)
    if (!known.includes(state.only)) state.only = null
    const kinds = state.only ? [state.only] : known, drawn = kinds.filter(k => sum(pts, k))
    const size = p => kinds.reduce((t, k) => t + p[k], 0), all = list => list.reduce((t, p) => t + size(p), 0)
    const total = all(pts), both = sum(pts, 'total'), change = total - all(before)
    const goals = pts.filter(p => p.goal), met = goals.filter(p => p.total >= p.goal).length
    const [streak, longest] = streaks(today), count = (v, word) => v + ' ' + word + (v === 1 ? '' : 's')
    const figure = (name, value, note) => h('div', null, h('dt', null, name), h('dd', null, value), h('dd', {class: 'note'}, note))

    const mean = total / (n === 90 ? n / 7 : n)
    // A week opens up into its days; a day opens in the Day view.
    const pick = p => { if (!p.week) return openDay(p.date); state.range = 7; state.end = p.date === today ? null : p.date; render() }
    const box = h('div', {class: 'hm-chart'}), ro = new win.ResizeObserver(() => drawTrend(box, bars, drawn.length ? drawn : kinds, mean, pick))
    ro.observe(box)
    renderCleanup.push(() => ro.disconnect())
    // Keep the figures current while a session runs.
    const minute = Math.floor(now / 60000)
    live.push(t => { if (active() && !state.end && Math.floor(t / 60000) !== minute && tip.hidden && !popover) setTimeout(render) })
    const label = d => pretty(d, {month: 'short', day: 'numeric', ...(d.slice(0, 4) !== today.slice(0, 4) && {year: 'numeric'})})
    return h('div', {class: 'hm-dash'},
      h('div', {class: 'hm-date'}, h('h1', null, 'Dashboard', h('span', null, `${label(pts[0].date)} to ${label(end)}`)),
        h('div', {class: 'hm-tools'},
          state.end && button('Today', () => { state.end = null; render() }),
          segmented('Show', [[null, 'All'], ...known.map(k => [k, kindName(k)])], state.only, k => { state.only = k; render() }),
          h('div', {class: 'hm-nav'},
            iconButton('chevron-left', `Previous ${n} days`, () => movePeriod(-1)),
            segmented('Period', [[7, '7 days'], [30, '30 days'], [90, '90 days']], n, v => { state.range = v; render() }),
            iconButton('chevron-right', `Next ${n} days`, () => movePeriod(1), {disabled: !state.end})))),
      h('div', {class: 'hm-sum'},
        h('div', {class: 'hm-total'},
          h('p', null, state.only ? kindName(state.only) + ' focus' : 'Total focus'),
          h('strong', null, short(total)),
          h('p', null, change ? `${short(Math.abs(change))} ${change > 0 ? 'more' : 'less'} than the ${n} days before` : `Same as the ${n} days before`),
          h('div', {class: 'hm-split', 'aria-hidden': 'true'}, known.filter(k => sum(pts, k)).map(k => h('i', {class: kinds.includes(k) ? '' : 'off', style: `${tint(k)};flex-grow:${sum(pts, k) / both}`}))),
          h('ul', null, known.map(k => h('li', {class: kinds.includes(k) ? '' : 'off'}, dot(k), kindName(k) + ' ', h('b', null, short(sum(pts, k))), both > 0 && ` ${Math.round(sum(pts, k) / both * 100)}%`)))),
        h('dl', null,
          figure('Daily average', short(total / n), `Focus on ${pts.filter(size).length} of ${n} days`),
          figure('Streak', count(streak, 'day'), `Longest ${count(longest, 'day')}`),
          figure('Goal met', goals.length ? `${met} of ${goals.length}` : 'Not set', goals.length ? 'By day' : 'Set one in the Day view'))),
      h('div', {class: 'hm-graphs'},
        h('section', {class: 'trend'},
          h('div', {class: 'hm-line'}, h('h2', null, 'Focus by ' + unit), h('span', {class: 'hm-gap'}),
            segmented('Chart', [['lines', 'Lines'], ['bars', 'Bars']], state.chart, c => { state.chart = c; render() })),
          box),
        heatmap(pts.map(p => p.date), kinds, now)),
      h('div', {class: 'hm-boards'}, ranking(bounds(pts[0].date)[0], bounds(end)[1], kinds), planBoard()))
  }

  function lookBack() {
    const locked = !journal.open && h('div', {class: 'hm-journal'}, gate('Unlock it to look back at this day in other years.'))
    // Past days are part of the journal, so none of them shows while it is locked.
    if (locked && journal.exists()) return locked
    const years = otherYears()
    if (!years.length) return locked || h('p', {class: 'hm-empty big'}, `Nothing on ${pretty(state.date, {month: 'long', day: 'numeric'})} in other years yet. What you write today will appear here next year.`)
    return h('div', {class: 'hm-years'}, locked, years.map(d => {
      const info = summary(d), text = journal.open && journal.entries[d]
      return h('article', null,
        h('header', null, h('h2', null, d.slice(0, 4)), h('span', null, pretty(d, {weekday: 'long'}))),
        info.total > 0 && h('p', {class: 'hm-yfocus'}, allKinds().filter(k => info.sum[k.id]).map(k => h('span', null, dot(k.id), k.name + ' ' + short(info.sum[k.id])))),
        text && h('p', {class: 'hm-text'}, text), planLists(d, true),
        button('Open this day', () => openDay(d)))
    }))
  }

  // ---------- focus types ----------
  function saveKinds(next) {
    focus.data.kinds = next
    saveFocus()
  }
  function openColors(anchor, value, pick) {
    if (popover?.anchor === anchor) return closePopover(true)
    const choose = color => { closePopover(true); pick(color) }
    const own = value.startsWith('#')
    const presets = h('div', {class: 'hm-presets'}, COLORS.map(([id, name]) => h('button', {type: 'button', 'aria-label': name, title: name, 'aria-pressed': String(id === value), style: '--kind:' + paint(id), onclick: () => choose(id)}, id === value && icon('check'))))
    const more = h('button', {type: 'button', class: 'hm-more', 'aria-expanded': 'false'}, h('i', own && {style: 'background:' + value}), 'Custom color')
    const el = h('div', {class: 'hm-colors', role: 'dialog', 'aria-label': 'Choose a color'}, presets, more)
    const expand = () => {
      // Start from the color in use, whatever form the theme gives it in.
      const now = own ? value : '#' + (win.getComputedStyle(presets.querySelector('[aria-pressed=true]') || presets.firstChild).backgroundColor.match(/\d+/g) || [47, 98, 224]).slice(0, 3).map(n => (+n).toString(16).padStart(2, '0')).join('')
      const mixer = colorMixer(now, color => { more.firstChild.style.background = color }, choose)
      more.setAttribute('aria-expanded', 'true')
      more.disabled = true
      el.append(mixer)
      placePopover(anchor, el, true)
      el.scrollIntoView({block: 'nearest'})
      mixer.firstChild.focus({preventScroll: true})
    }
    more.onclick = expand
    openPopover(anchor, el, true)
    if (own) expand()
    else (presets.querySelector('[aria-pressed=true]') || more).focus({preventScroll: true})
  }
  // Hue, saturation and brightness, each 0 to 1 except hue in degrees.
  function toHex(hue, sat, val) {
    const f = n => { const k = (n + hue / 60) % 6; return Math.round(255 * (val - val * sat * Math.max(0, Math.min(k, 4 - k, 1)))) }
    return '#' + [5, 3, 1].map(n => f(n).toString(16).padStart(2, '0')).join('')
  }
  function fromHex(hex) {
    const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255), top = Math.max(r, g, b), d = top - Math.min(r, g, b)
    const hue = !d ? 0 : top === r ? (g - b) / d + 6 : top === g ? (b - r) / d + 2 : (r - g) / d + 4
    return [hue % 6 * 60, top ? d / top : 0, top]
  }
  // The app's own picker: a field for saturation and brightness, a hue bar and the hex code.
  function colorMixer(start, preview, choose) {
    let [hue, sat, val] = fromHex(start), hex = start.toLowerCase()
    const knob = h('i'), field = h('div', {class: 'hm-field-color', tabindex: '0', role: 'slider', 'aria-label': 'Saturation and brightness, use the arrow keys'}, knob)
    const bar = h('input', {type: 'range', min: '0', max: '359', step: '1', class: 'hm-hue', 'aria-label': 'Hue'})
    const code = h('input', {type: 'text', maxlength: '7', spellcheck: 'false', autocomplete: 'off', 'aria-label': 'Hex color'})
    const show = typing => {
      field.style.setProperty('--hue', toHex(hue, 1, 1))
      bar.style.setProperty('--hue', toHex(hue, 1, 1))
      knob.setAttribute('style', `left:${sat * 100}%;top:${(1 - val) * 100}%;background:${hex}`)
      field.setAttribute('aria-valuenow', String(Math.round(sat * 100)))
      field.setAttribute('aria-valuetext', `Saturation ${Math.round(sat * 100)}%, brightness ${Math.round(val * 100)}%`)
      bar.value = Math.round(hue) % 360
      if (!typing) code.value = hex
      preview(hex)
    }
    const mix = () => { hex = toHex(hue, sat, val); show() }
    const limit = n => Math.max(0, Math.min(1, n))
    const drag = e => {
      const box = field.getBoundingClientRect()
      sat = limit((e.clientX - box.left) / box.width)
      val = limit(1 - (e.clientY - box.top) / box.height)
      mix()
    }
    field.onpointerdown = e => { field.setPointerCapture(e.pointerId); drag(e) }
    field.onpointermove = e => { if (field.hasPointerCapture(e.pointerId)) drag(e) }
    field.onkeydown = e => {
      const move = {ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1]}[e.key]
      if (!move) return
      e.preventDefault()
      // The arrows also change the day elsewhere in the app.
      e.stopPropagation()
      const step = e.shiftKey ? .1 : .02
      sat = limit(sat + move[0] * step)
      val = limit(val + move[1] * step)
      mix()
    }
    bar.oninput = () => { hue = +bar.value; mix() }
    const read = () => { const m = code.value.trim().match(/^#?([0-9a-f]{6})$/i); return m && '#' + m[1].toLowerCase() }
    code.oninput = () => {
      const typed = read()
      if (!typed) return
      hex = typed
      ;[hue, sat, val] = fromHex(hex)
      show(true)
    }
    code.onblur = () => { code.value = hex }
    show()
    return h('form', {class: 'hm-mixer', onsubmit: e => { e.preventDefault(); if (doc.activeElement !== code || read()) choose(hex) }},
      field, bar, h('div', {class: 'hm-line'}, code, h('button', {type: 'submit', class: 'hm-b primary'}, 'Use')))
  }
  const swatch = (label, color, pick) => h('button', {type: 'button', class: 'hm-swatch', 'aria-label': label, title: label, 'aria-haspopup': 'dialog', 'aria-expanded': 'false', style: '--kind:' + paint(color), onclick: e => openColors(e.currentTarget, color, pick)})
  const nextColor = list => COLORS.map(c => c[0]).find(c => !list.some(k => !k.gone && k.color === c)) || 'accent'
  // Returns the list with the type added, or a message.
  function withKind(list, text, color) {
    const name = text.trim(), same = list.find(k => k.name.toLowerCase() === name.toLowerCase())
    if (!name) return 'Enter a name.'
    if (same && !same.gone) return `You already have ${same.name}.`
    if (list.filter(k => !k.gone).length >= MAX_KINDS) return `You can have up to ${MAX_KINDS} types.`
    // Adding a deleted type again brings it back with its sessions.
    if (same) return list.map(k => k === same ? {id: k.id, name, color: color || k.color} : k)
    let n = Date.now()
    while (list.some(k => k.id === 'type-' + n.toString(36))) n++
    return [...list, {id: 'type-' + n.toString(36), name, color: color || nextColor(list)}]
  }
  // Used for the first start and in Settings. `save` takes the whole new list.
  function kindEditor(list, save, ideas = []) {
    const shown = list.filter(k => !k.gone)
    const apply = next => { state.typeError = ''; save(next); render() }
    const change = (kind, props) => apply(list.map(k => k === kind ? {...k, ...props} : k))
    const fail = text => { state.typeError = text; render() }
    const add = (text, color) => {
      const next = withKind(list, text, color)
      if (typeof next === 'string') return fail(next)
      Object.assign(state, {typeText: '', typeColor: null})
      apply(next)
    }
    const rename = (kind, input) => {
      const name = input.value.trim()
      if (name === kind.name) { input.value = name; return }
      if (!name) return fail('A type needs a name.')
      if (list.some(k => k !== kind && k.name.toLowerCase() === name.toLowerCase())) return fail(`${name} is already used by another type.`)
      change(kind, {name})
    }
    const remove = kind => apply(focus.data.sessions.some(s => kindOf(s) === kind.id) ? list.map(k => k === kind ? {...k, gone: true} : k) : list.filter(k => k !== kind))
    const row = kind => {
      const input = h('input', {type: 'text', maxlength: '30', value: kind.name, 'aria-label': 'Name of ' + kind.name})
      input.onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) input.blur() }
      input.onchange = () => rename(kind, input)
      const last = save === saveKinds && shown.length === 1
      return h('li', null, swatch('Color of ' + kind.name, kind.color, color => change(kind, {color})), input,
        iconButton('trash-2', last ? 'Keep at least one type' : 'Delete ' + kind.name, () => remove(kind), {disabled: last}))
    }
    const color = state.typeColor || nextColor(list)
    const text = h('input', {type: 'text', maxlength: '30', value: state.typeText, placeholder: 'New type', 'aria-label': 'New type'})
    text.oninput = () => { state.typeText = text.value }
    const left = ideas.filter(n => !shown.some(k => k.name.toLowerCase() === n.toLowerCase()))
    return h('div', {class: 'hm-kinds'},
      shown.length > 0 && h('ul', null, shown.map(row)),
      shown.length < MAX_KINDS && h('form', {onsubmit: e => { e.preventDefault(); add(text.value, state.typeColor) }},
        swatch('Color of the new type', color, c => { state.typeColor = c; render() }), text, h('button', {type: 'submit', class: 'hm-b'}, 'Add')),
      h('p', {class: 'hm-error', role: 'alert'}, state.typeError),
      left.length > 0 && shown.length < MAX_KINDS && h('div', {class: 'hm-line hm-ideas'}, h('span', null, 'Ideas'), left.map(n => button(n, () => add(n), '', {'aria-label': 'Add ' + n}))))
  }
  // The first start, before there is any type or session.
  function setup() {
    const finish = () => {
      // A name typed but not added counts too.
      const list = state.typeText.trim() ? withKind(state.setup, state.typeText, state.typeColor) : state.setup
      if (typeof list === 'string' || !list.length) { state.typeError = typeof list === 'string' ? list : 'Add at least one type.'; return render() }
      saveKinds(list)
      Object.assign(state, {setup: [], typeText: '', typeColor: null, typeError: ''})
      render()
      page.scrollTop = 0
    }
    return h('div', {class: 'hm-setup'}, h('h1', null, 'What do you focus on?'),
      h('p', null, 'Add the kinds of work you want to time and give each a color. You can change them later in Settings.'),
      h('p', null, 'Already use HARU on another device? Let this vault finish syncing first, and your records will appear here.'),
      kindEditor(state.setup, next => { state.setup = next; return true }, ['Study', 'Work', 'Reading', 'Writing', 'Side project', 'Exercise']),
      button('Start using HARU', finish, 'primary'))
  }

  // ---------- settings ----------
  function settings() {
    return h('div', {class: 'hm-settings'}, h('div', {class: 'hm-date'}, h('h1', null, 'Settings')),
      h('section', null, h('h2', null, 'Focus types'),
        h('p', null, 'What you spend focus time on. Deleting a type keeps the sessions you recorded with it.'),
        kindEditor(allKinds(), saveKinds)),
      h('section', null, h('h2', null, 'iCloud Calendar'),
        h('p', null, 'Shows your events on the timeline of each day. It only reads: nothing in your calendar is ever changed.'),
        calendar.status === 'off' ? cloudForm() : cloudStatus()),
      // A phone has no sidebar to open it from.
      onPhone() && h('section', {class: 'hm-feedback'}, h('h2', null, 'Send feedback'), feedbackForm()))
  }
  // The form lives in state, because leaving the window to copy a password locks the journal and redraws the page.
  function cloudForm() {
    const {sample} = calendar, form = state.cloud ||= {account: sample?.account || '', password: sample?.password || '', message: '', busy: false}
    const field = (key, type, placeholder) => {
      const input = h('input', {type, autocomplete: 'off', placeholder, value: form[key], readonly: !!sample, disabled: form.busy})
      input.oninput = () => { form[key] = input.value }
      return input
    }
    const redraw = () => { if (state.view === 'settings') render() }
    return h('form', {
      onsubmit: async e => {
        e.preventDefault()
        if (form.busy) return
        const account = form.account.trim(), password = form.password.trim()
        if (!account || !password) { form.message = 'Enter both your Apple Account email and an app-specific password.'; return redraw() }
        Object.assign(form, {busy: true, message: ''})
        redraw()
        form.message = await calendar.connect(account, password) || ''
        form.busy = false
        if (calendar.status !== 'off') state.cloud = null
        redraw()
      }
    },
    h('label', null, 'Apple Account email', field('account', 'email', 'name@icloud.com')),
    h('label', null, 'App-specific password', field('password', 'password', 'xxxx-xxxx-xxxx-xxxx')),
    h('p', null, ...sample ? ['This preview uses a sample account, so there is nothing to type here.']
      : ['Not your normal Apple password. Create one at ', h('a', {href: 'https://account.apple.com', target: '_blank', rel: 'noopener'}, 'account.apple.com'), ' under Sign-In and Security. It is kept in Obsidian\'s secret storage.']),
    h('p', {class: 'hm-problem', role: 'status'}, form.message),
    h('div', {class: 'hm-line'}, h('button', {type: 'submit', class: 'hm-b primary', disabled: form.busy}, form.busy ? 'Connecting' : 'Connect')))
  }
  function cloudStatus() {
    const seen = calendar.version
    live.push(() => { if (calendar.version !== seen) setTimeout(() => { if (state.view === 'settings') render() }) })
    const note = calendar.problem || (calendar.status === 'connecting' ? 'Connecting' : calendar.updated ? 'Updated ' + time(calendar.updated) : 'Events load when you open a day.')
    return h('div', null,
      h('div', {class: 'hm-line hm-account'}, h('div', {class: 'hm-copy'}, h('span', null, calendar.account), h('small', {class: calendar.problem ? 'hm-problem' : '', role: 'status'}, note)),
        h('span', {class: 'hm-gap'}), button('Refresh', () => { calendar.refresh(); render() }), button('Disconnect', () => { calendar.disconnect(); render() })),
      calendar.calendars.length > 0 && h('h3', null, 'Calendars to show'),
      h('ul', null, calendar.calendars.map(c => h('li', null, h('label', null,
        h('input', {type: 'checkbox', checked: calendar.shown(c.id), 'aria-label': c.name, onchange: () => { calendar.toggle(c.id); render() }}), h('i', {style: 'background:' + c.color}), c.name)))))
  }

  // ---------- session mode: focus minus break, against a Pomodoro of the chosen lengths ----------
  const ratio = () => focus.data.pomodoro || [45, 15]
  function pomodoro(t) {
    const [f, b] = ratio(), m = t % (f + b)
    return (f - b) * Math.floor(t / (f + b)) + (m <= f ? m : 2 * f - m)
  }
  function openRatio(anchor, changed) {
    if (popover?.anchor === anchor) return closePopover(true)
    const el = h('div', {class: 'hm-ratio', role: 'dialog', 'aria-label': 'Pomodoro lengths'})
    const error = h('p', {class: 'hm-error', role: 'alert'})
    const set = next => {
      focus.data.pomodoro = next
      saveFocus()
      changed()
      paint()
    }
    const input = (label, max) => h('input', {type: 'number', min: '1', max: String(max), step: '1', 'aria-label': label + ', minutes'})
    const work = input('Focus', 180), rest = input('Break', 60), presets = h('div')
    work.onchange = rest.onchange = () => {
      const f = +work.value, b = +rest.value
      const ok = Number.isInteger(f) && Number.isInteger(b) && f >= 1 && f <= 180 && b >= 1 && b <= 60
      error.textContent = ok ? '' : 'Focus takes 1–180 minutes, break 1–60.'
      if (ok) set([f, b])
    }
    function paint() {
      const [f, b] = ratio()
      work.value = f
      rest.value = b
      presets.replaceChildren(segmented('Presets', [[25, 5], [45, 15], [50, 10], [90, 20]].map(p => [p.join('/'), p.join('/')]), f + '/' + b, v => { error.textContent = ''; set(v.split('/').map(Number)) }))
    }
    paint()
    el.append(presets, h('div', {class: 'hm-line'}, h('label', null, 'Focus', work), h('label', null, 'Break', rest), h('span', null, 'minutes')), error)
    el.onkeydown = e => { if (e.key === 'Enter' && e.target.matches('input')) { e.target.onchange(); e.target.select() } }
    openPopover(anchor, el)
    work.focus({preventScroll: true})
  }
  function liveRange(minutes) {
    let span = 10
    while (minutes >= span * .8) {
      const next = span < 30 ? span + 10 : span < 120 ? span + 30 : span + 60
      const t = (minutes - span * .8) * 20
      if (t < 1) return span + (next - span) * t * t * (3 - 2 * t)
      span = next
    }
    return span
  }
  // Round only the transitions, so a later break never bends an earlier stretch of focus.
  function livePath(points, x, y) {
    const at = ([t, v]) => x(t) + ' ' + y(v), mix = (a, b, f) => a.map((v, i) => v + (b[i] - v) * f)
    let d = 'M' + at(points[0])
    for (let i = 1; i < points.length - 1; i++) {
      const [a, b, c] = points.slice(i - 1, i + 2), before = b[0] - a[0], after = c[0] - b[0]
      if (before <= 0 || after <= 0) continue
      const r = Math.min(3, before * (i === 1 ? 1 : .5), after * (i === points.length - 2 ? 1 : .5))
      d += ` L${at(mix(b, a, r / before))} Q${at(b)} ${at(mix(b, c, r / after))}`
    }
    return d + ' L' + at(points.at(-1))
  }
  // The window starts at 10 minutes and widens smoothly as the session nears its edge.
  function drawLive(box, s, now) {
    const w = box.clientWidth, ht = box.clientHeight
    if (!w || !ht) return
    const [work, rest] = ratio(), cycle = work + rest
    const elapsed = s ? Math.max(0, (now - s.start) / 60000) : 0, right = liveRange(elapsed)
    if (s && liveRange(elapsed + 1 / 60) !== right) {
      win.cancelAnimationFrame(frame)
      frame = win.requestAnimationFrame(() => { if (box.isConnected && s.end == null) drawLive(box, s, Date.now()) })
    }
    const gap = right / Math.max(2, Math.floor((w - 100) / 68)), tick = [10, 30, 60].find(n => n >= gap) || 60 * Math.ceil(gap / 60)
    const mine = s ? [...new Set([s.start, now, ...s.breaks.flat().filter(t => t != null)])].sort((a, b) => a - b).map(t => {
      const m = metrics(s, t)
      return [(t - s.start) / 60000, (m.focus - m.rest) / 60000]
    }) : []
    const ref = [[0, 0]]
    for (let t = work; t < right; t += t % cycle === work ? rest : work) ref.push([t, pomodoro(t)])
    ref.push([right, pomodoro(right)])
    const vals = mine.concat(ref).map(p => p[1]), hi = Math.max(10, ...vals) * 1.06, lo = Math.min(0, ...vals) * 1.06
    const step = Math.max(1, Math.ceil((hi - lo) / (ht < 300 ? 4 : 7)))
    const x = t => 50 + t * (w - 100) / right, y = v => ht - 32 - (v - lo) * (ht - 54) / (hi - lo)
    box.replaceChildren()
    const el = svg(box, 'svg', {width: w, height: ht, role: 'img', 'aria-label': `Focus minutes minus break minutes, compared with a ${work}/${rest} Pomodoro`})
    for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) {
      svg(el, 'line', {x1: 50, x2: w - 50, y1: y(v), y2: y(v), class: v ? 'grid' : 'axis'})
      svg(el, 'text', {x: 40, y: y(v) + 4, 'text-anchor': 'end'}, v + 'm')
    }
    for (let i = 0; i <= Math.floor(right / tick); i++) {
      const t = i * tick
      svg(el, 'text', {x: x(t), y: ht - 9, 'text-anchor': 'middle'}, t >= 60 && t % 60 === 0 ? t / 60 + 'h' : t + 'm')
    }
    const c = ink(s ? kindOf(s) : chosen())
    svg(el, 'line', {x1: x(elapsed), x2: x(elapsed), y1: 12, y2: ht - 32, stroke: c, 'stroke-opacity': .45, 'stroke-dasharray': '3 5'})
    svg(el, 'path', {d: livePath(ref, x, y), class: 'ref'})
    if (mine.length) {
      const cx = x(elapsed), cy = y(mine.at(-1)[1])
      svg(el, 'path', {d: livePath(mine, x, y), fill: 'none', stroke: c, 'stroke-width': 3.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round'})
      svg(el, 'circle', {cx, cy, r: 10, fill: c, class: 'pulse'})
      svg(el, 'circle', {cx, cy, r: 5, fill: c})
    }
  }
  function sessionMode() {
    const s = active(), kind = s ? kindOf(s) : chosen()
    const box = h('div', {class: 'hm-live'}), t = h('div', {class: 'hm-clock'}, '00:00:00'), rest = h('div', {class: 'hm-rest'}, '00:00:00')
    live.push(now => {
      if (s) {
        const m = metrics(s, now)
        t.textContent = clock(m.focus)
        rest.textContent = clock(m.rest)
      }
      drawLive(box, s, now)
    })
    const ro = new win.ResizeObserver(() => drawLive(box, s, Date.now()))
    ro.observe(box)
    renderCleanup.push(() => ro.disconnect())
    const leave = () => { state.immersive = false; render() }
    const lengths = h('span')
    const label = () => { lengths.textContent = 'Pomodoro ' + ratio().join('/') }
    label()
    return h('div', {class: 'hm-immersive'},
      h('header', null,
        h('div', {class: 'hm-task'}, h('h1', null, s ? nameOf(s) : 'Ready to focus'),
          h('p', null, s ? [dot(kind, paused(s) ? 'rest' : ''), kindName(kind) + (paused(s) ? ', on break' : '')] : 'Choose a type and start.')),
        h('div', {class: 'hm-line'}, h('span', {class: 'hm-key', style: tint(kind)}, 'You'),
          h('button', {type: 'button', class: 'hm-b hm-key ref', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', title: 'Change Pomodoro lengths', onclick: e => openRatio(e.currentTarget, () => { label(); drawLive(box, s, Date.now()) })}, lengths, icon('chevron-down')),
          iconButton('minimize-2', 'Leave session mode', leave))),
      box,
      h('div', {class: 'hm-deck'},
        h('div', null, h('small', null, 'Focus'), t),
        s ? h('div', {class: 'hm-line'}, button(paused(s) ? 'Resume' : 'Pause', togglePause), button('Stop', stop, 'primary'))
          : h('div', {class: 'hm-line'}, kindPicker(chosen(), k => { state.kind = k; render() }), button('Start', start, 'primary')),
        h('div', null, h('small', null, 'Break'), rest)))
  }

  // ---------- render ----------
  let renderCleanup = []
  function render() {
    if (dead) return
    const y = page.scrollTop, was = root.contains(doc.activeElement) ? doc.activeElement : null
    renderCleanup.forEach(f => f())
    renderCleanup = []
    live = []
    syncEntry = null
    stale = false
    tip.hidden = true
    const writing = popover?.anchor === feedbackButton && !!popover
    closePopover()
    win.cancelAnimationFrame(frame)
    const fresh = isNew()
    root.classList.toggle('hm-full', state.immersive && !fresh)
    root.classList.toggle('hm-new', fresh)
    if (fresh) page.replaceChildren(h('main', null, setup()), tip, toastBox)
    else if (state.immersive) page.replaceChildren(sessionMode(), toastBox)
    else {
      const body = state.view === 'dashboard' ? [dashboard()]
        : state.view === 'settings' ? [settings()]
        : state.view === 'years' ? [dateBar(), lookBack()]
          : [dateBar(), week(), ribbon(), h('div', {class: 'hm-grid'}, timer(), journalPane(), sessions())]
      page.replaceChildren(h('main', null, ...body), tip, toastBox)
      paintRail()
    }
    tick()
    page.scrollTop = y
    // Many types scroll sideways on a phone: keep the chosen one in view.
    for (const b of page.querySelectorAll('.hm-dash > .hm-date .hm-seg > [aria-pressed=true]')) {
      const row = b.parentElement
      row.scrollLeft = b.offsetLeft - row.offsetLeft - (row.clientWidth - b.offsetWidth) / 2
    }
    // Rebuilding drops keyboard focus: give it back to the same control, or to the app.
    if (was) {
      const name = el => el.getAttribute('aria-label') || el.textContent
      const same = was === root ? null : [...root.querySelectorAll(was.tagName)].find(el => name(el) === name(was) && el.type !== 'textarea')
      ;(same || root).focus({preventScroll: true})
    }
    if (writing && !fresh && !state.immersive && !onPhone()) openFeedback()
  }
  // Records changed on another device. Waits while something is being typed or chosen, which a redraw would interrupt.
  function refresh() {
    if (dead) return
    if (journal.open) syncEntry?.()
    const at = doc.activeElement
    stale = unlocking || !!popover || root.contains(at) && at.matches('input, textarea')
    if (!stale) render()
  }
  function tick() {
    if (stale) refresh()
    if (journal.open && Date.now() - state.last >= LOCK_AFTER) return lock()
    const now = Date.now()
    for (const f of live) f(now)
  }

  // ---------- wiring ----------
  const on = (target, name, fn, options) => {
    target.addEventListener(name, fn, options)
    cleanup.push(() => target.removeEventListener(name, fn, options))
  }
  for (const name of ['keydown', 'pointerdown', 'pointermove', 'wheel', 'input', 'touchstart'])
    on(doc, name, e => { if (e.isTrusted && root.contains(e.target)) state.last = Date.now() }, {capture: true, passive: true})
  on(doc, 'pointerdown', e => {
    if (popover && !popover.el.contains(e.target) && !popover.anchor.contains(e.target)) closePopover()
  }, true)
  on(root, 'keydown', e => {
    if (e.key === 'Escape' && popover) return closePopover(true)
    if (isNew()) return
    if (e.key === 'Escape' && state.immersive) { state.immersive = false; return render() }
    if (e.target.closest('input,textarea,select') || e.metaKey || e.ctrlKey || e.altKey || state.immersive || state.view === 'settings') return
    if (state.view === 'dashboard') {
      if (e.key === 'ArrowLeft') movePeriod(-1)
      else if (e.key === 'ArrowRight' && state.end) movePeriod(1)
      return
    }
    if (e.key === 'ArrowLeft') setDate(shift(state.date, -1))
    else if (e.key === 'ArrowRight') setDate(shift(state.date, 1))
    else if (e.key === 't') setDate(dayOf())
  })
  const beat = setInterval(tick, 1000)
  root.classList.add('hm')
  root.tabIndex = -1
  root.replaceChildren(rail, page)
  render()

  return {
    lock, render, refresh, stop, togglePause, show,
    view: () => state.view,
    toggle: () => active() ? stop() : start(),
    immerse: () => { state.immersive = true; render() },
    destroy() {
      if (journal.open) { saveJournal(); journal.lock() }
      dead = true
      clearInterval(beat)
      clearTimeout(toastTimer)
      renderCleanup.forEach(f => f())
      cleanup.forEach(f => f())
      root.replaceChildren()
      root.classList.remove('hm', 'hm-full', 'hm-new')
    }
  }
}
