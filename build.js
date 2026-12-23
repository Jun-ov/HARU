// Joins the source files into main.js. Usage: node build.js
const fs = require('fs')
const read = name => fs.readFileSync(__dirname + '/src/' + name, 'utf8')
fs.writeFileSync(__dirname + '/main.js', `/*
HARU, copyright (c) 2026 Jun-ov. All rights reserved, see LICENSE in the repository. Not open source.
Includes ical.js 2.2.1, Mozilla Public License 2.0, https://github.com/kewisch/ical.js
*/
${read('storage.js')}
${read('crypto.js')}
${read('core.js')}
const ICAL = (() => {
const module = {exports: {}}, exports = module.exports
${read('ical.js')}
return module.exports
})()

${read('calendar.js')}
${read('plugin.js')}`)
