// One printable US keyboard character per reviewed step. Never accept a
// shortcut, control character or user-supplied key name.
const keys = new Map()
for (const c of 'abcdefghijklmnopqrstuvwxyz') {
  keys.set(c, c)
  keys.set(c.toUpperCase(), 'Shift_L+' + c)
}
for (const [i, c] of [...'0123456789'].entries()) {
  keys.set(c, c)
  keys.set(')!@#$%^&*('[i], 'Shift_L+' + c)
}
for (const [normal, shifted, key] of [
  ['-', '_', 'minus'],
  ['=', '+', 'equal'],
  ['[', '{', 'bracketleft'],
  [']', '}', 'bracketright'],
  ['\\', '|', 'backslash'],
  [';', ':', 'semicolon'],
  ["'", '"', 'apostrophe'],
  [',', '<', 'comma'],
  ['.', '>', 'period'],
  ['/', '?', 'slash'],
  ['`', '~', 'grave'],
]) {
  keys.set(normal, key)
  keys.set(shifted, 'Shift_L+' + key)
}
keys.set(' ', 'space')
export function literalKey(value) {
  const key = keys.get(value)
  if (!key) throw Error('Expected one printable ASCII character')
  return key
}

// One press_key per run. A held Shift affects every printable key in the
// chord. Never take a key name, modifier or command from the caller.
export function textChords(body) {
  const out = []
  for (const c of body) {
    if (c === '\n') {
      out.push({ key: 'Return', text: c })
      continue
    }
    const key = literalKey(c)
    const shifted = key.startsWith('Shift_L+')
    const prior = out.at(-1)
    if (
      prior &&
      prior.key !== 'Return' &&
      prior.text.length < 20 &&
      (c === ' ' || prior.key.startsWith('Shift_L+') === shifted)
    ) {
      prior.text += c
      prior.key += '+' + key.replace(/^Shift_L\+/, '')
    } else out.push({ key, text: c })
  }
  return out
}
export const canTypeBody = (body) =>
  body.length >= 1 &&
  body.length <= 64 &&
  body.trim() === body &&
  !body.includes('  ') &&
  [...body].every((c) => keys.has(c))
