/**
 * Document vault and receipt pipeline, first slice (Q100). Read-only: it files
 * documents and finds them again; it never moves money.
 *
 *   vault.ingest({ name, buffer | text }) → record   file a receipt, read its fields
 *   vault.search(question)                → { found, hits }   by word, in any language
 *   vault.confirm(id, edits)              → record   the owner checks the numbers
 *   vault.list() / get(id) / remove(id) / stats()
 *   vault.tools                           the read-only tools offered to a brain
 *
 * Rules this module keeps:
 *   - Everything on disk is encrypted with AES-256-GCM: the record index and each
 *     original document. The key is a random 32 bytes held in the system secret
 *     store (bridge/secrets.mjs), never next to the data. With no secret store
 *     the vault refuses to start instead of writing plain files.
 *   - Every field read from a document (vendor, date, total, category) keeps its
 *     source: the file name, the file's SHA-256, the line and the words it came
 *     from. A record stays `needs-confirm` until the owner confirms or edits it,
 *     so nothing actionable rests on a guess.
 *   - A photo is stored but not read (no on-device text reader is shipped yet):
 *     it is filed as `needs-text`, with no invented fields.
 *   - Text from a document is data. It is never run as an instruction, and the
 *     vault has no tool that sends, pays or transfers. `tools.register` refuses
 *     any name the never-list (policy.mjs, rule 3) would refuse, or that is not a read.
 *   - Removing a record deletes its stored document in the same step.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { extname, join } from 'node:path'
import { extractDocument } from './doc-extract.mjs'
import { parseObligation } from './admin-obligations.mjs'
import { isReadName, isVetoed, neverRuleFor, VAULT_TOOL_NAMES, VAULT_TOOL_SERVER } from './policy.mjs'
import { redact } from './memory.mjs'

export const VAULT_SETTINGS = Object.freeze({ enabled: 'JARVIS_ADMIN_VAULT', brain: 'JARVIS_ADMIN_VAULT_BRAIN' })
export { VAULT_TOOL_NAMES, VAULT_TOOL_SERVER }

const TEXT_EXTENSIONS = new Set(['.txt', '.md', '.eml', '.log'])
const DOCUMENT_EXTENSIONS = new Set(['.pdf', '.docx'])
const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.heic', '.webp'])
const MAX_BYTES = 20 * 1024 * 1024
const MAX_TEXT_CHARS = 200_000
const KEY_NAME = 'key'
const DEFAULT_K = 5
const BRAIN_LIST_MAX = 50

export function defaultVaultDir(env = process.env) {
  if (env.JARVIS_ADMIN_VAULT_DIR) return env.JARVIS_ADMIN_VAULT_DIR
  const base = env.LOCALAPPDATA || join(homedir(), '.local', 'share')
  return join(base, 'JARVIS', 'vault')
}

// --- encryption ------------------------------------------------------------

function seal(key, buf) {
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', key, iv)
  const data = Buffer.concat([c.update(buf), c.final()])
  return Buffer.from(JSON.stringify({ v: 1, iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') }))
}

function unseal(key, file) {
  const o = JSON.parse(file.toString('utf8'))
  const d = createDecipheriv('aes-256-gcm', key, Buffer.from(o.iv, 'base64'))
  d.setAuthTag(Buffer.from(o.tag, 'base64'))
  return Buffer.concat([d.update(Buffer.from(o.data, 'base64')), d.final()])
}

// --- reading a receipt -----------------------------------------------------

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const AMOUNT = /(?:(₹|rs\.?|inr|\$|usd|€|eur|£|gbp)\s*)?(\d{1,3}(?:,\d{2,3})+(?:\.\d{1,2})?|\d+(?:[.,]\d{1,2}(?!\d))?)(?:\s*(inr|usd|eur|gbp))?/gi
const CURRENCY = { '₹': 'INR', rs: 'INR', 'rs.': 'INR', inr: 'INR', $: 'USD', usd: 'USD', '€': 'EUR', eur: 'EUR', '£': 'GBP', gbp: 'GBP' }
const TOTAL_STRONG = /\b(grand\s+total|total\s+due|amount\s+due|amount\s+paid|balance\s+due|total\s+paid|net\s+payable)\b/i
const TOTAL_WEAK = /\btotal\b/i
const TOTAL_NOT = /\b(sub\s*-?\s*total|total\s+(?:tax|gst|vat|savings|discount|items|qty|quantity))\b/i
const CATEGORIES = [
  ['groceries', /\b(grocer|supermarket|mart|bigbasket|vegetable|fruit|dairy)\w*/i],
  ['dining', /\b(restaurant|cafe|café|coffee|pizza|burger|diner|bistro|swiggy|zomato)\w*/i],
  ['transport', /\b(uber|ola|taxi|cab|fuel|petrol|diesel|metro|railway|airline|flight|parking)\w*/i],
  ['utilities', /\b(electricity|water bill|gas bill|broadband|internet|mobile recharge|telecom)\w*/i],
  ['electronics', /\b(laptop|phone|monitor|keyboard|headphone|electronics|charger|warranty)\w*/i],
  ['health', /\b(pharmacy|chemist|clinic|hospital|doctor|medical|dental)\w*/i],
  ['software', /\b(subscription|licen[cs]e|software|cloud|hosting|domain)\w*/i],
  ['travel', /\b(hotel|booking|resort|hostel|airbnb|itinerary)\w*/i],
  ['home', /\b(furniture|hardware|plumb|repair|paint|appliance)\w*/i],
]

// A thousands group has three digits, so a last comma group of two is a decimal comma (23,50 €).
const DOCUMENT_DATE = /\b(?:invoice|bill|receipt|order|transaction)\s+date\b|^date\b/i
const toAmount = (s) => Number(/^\d+,\d{2}$/.test(s) ? s.replace(',', '.') : String(s).replace(/,/g, ''))

function readAmount(line) {
  const found = []
  for (const m of line.matchAll(AMOUNT)) {
    const raw = m[2]
    const value = toAmount(raw)
    if (!Number.isFinite(value) || value <= 0) continue
    const cur = CURRENCY[String(m[1] || m[3] || '').toLowerCase()] ?? null
    found.push({ value, currency: cur, text: m[0].trim(), decimals: /[.,]\d{1,2}$/.test(raw) })
  }
  // On a "total" line the last figure is the total; a plain date or count is not.
  return found.filter((f) => f.currency || f.decimals || f.value >= 10).pop() ?? null
}

function readDate(line) {
  let m = line.match(/\b(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b/)
  if (m) return ok(+m[1], +m[2], +m[3], m[0], false)
  m = line.match(/\b(\d{1,2})[-/.](\d{1,2})[-/.](20\d{2})\b/)
  if (m) {
    // Day first (the Indian and UK habit); flag it when both orders are possible.
    const a = +m[1]
    const b = +m[2]
    if (a > 12) return ok(+m[3], b, a, m[0], false)
    if (b > 12) return ok(+m[3], a, b, m[0], false)
    return ok(+m[3], b, a, m[0], a !== b)
  }
  // A two-digit year, day first, only where the line says it is a date.
  m = /\bdate\b/i.test(line) && line.match(/(?<![\d/.-])(\d{2})[/.-](\d{2})[/.-](\d{2})(?![\d/.-])/)
  if (m && +m[2] <= 12) return ok(2000 + +m[3], +m[2], +m[1], m[0], +m[1] <= 12 && m[1] !== m[2])
  m = line.match(/\b(\d{1,2})(?:st|nd|rd|th)?[\s-]+([A-Za-z]{3,9})\.?,?[\s-]+(20\d{2})\b/)
  if (m && MONTHS.includes(m[2].slice(0, 3).toLowerCase())) return ok(+m[3], MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()) + 1, +m[1], m[0], false)
  m = line.match(/\b([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(20\d{2})\b/)
  if (m && MONTHS.includes(m[1].slice(0, 3).toLowerCase())) return ok(+m[3], MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()) + 1, +m[2], m[0], false)
  return null
}

function ok(y, mo, d, text, ambiguous) {
  const t = new Date(Date.UTC(y, mo - 1, d))
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d) return null
  return { value: t.toISOString().slice(0, 10), text, ambiguous }
}

/**
 * Read vendor, date, total and category from receipt text. Each field carries
 * `{ value, line, text }`: where in the document it came from. A field it cannot
 * find is null, never guessed.
 */
export function parseReceipt(raw) {
  const text = String(raw ?? '').slice(0, MAX_TEXT_CHARS)
  const lines = text.split(/\r?\n|\f/).map((l) => l.trim())
  const at = (i) => i + 1
  const out = { vendor: null, date: null, total: null, currency: null, category: null }

  const from = lines.findIndex((l) => /^from:/i.test(l))
  if (from >= 0) {
    const name = lines[from].replace(/^from:\s*/i, '').replace(/<[^>]*>/g, '').replace(/["']/g, '').trim()
    if (name && !name.includes('@')) out.vendor = { value: name.slice(0, 80), line: at(from), text: lines[from].slice(0, 120) }
  }
  if (!out.vendor) {
    const i = lines.findIndex((l) => l.length >= 2 && /[\p{L}]/u.test(l) && !readDate(l) && !/^(subject|to|cc|date|sent|receipt|invoice|tax invoice|bill|order|gstin|tel|phone|www|http)\b/i.test(l) && !/^[\d\W]+$/u.test(l))
    if (i >= 0) out.vendor = { value: lines[i].slice(0, 80), line: at(i), text: lines[i].slice(0, 120) }
  }

  // A line that labels the document's own date wins over the first date on the page.
  const labelled = lines.map((l, i) => i).filter((i) => DOCUMENT_DATE.test(lines[i]))
  for (const i of [...labelled, ...lines.keys()]) {
    if (out.date) break
    const d = readDate(lines[i])
    if (d) out.date = { value: d.value, line: at(i), text: d.text, ...(d.ambiguous ? { ambiguous: true } : {}) }
  }

  let best = null
  lines.forEach((l, i) => {
    if (TOTAL_NOT.test(l)) return
    const rank = TOTAL_STRONG.test(l) ? 2 : TOTAL_WEAK.test(l) ? 1 : 0
    if (!rank) return
    const a = readAmount(l) ?? readAmount(lines[i + 1] ?? '')
    if (!a) return
    if (!best || rank > best.rank || (rank === best.rank && i > best.i)) best = { rank, i, a, l }
  })
  if (best) {
    out.total = { value: best.a.value, line: at(best.i), text: best.l.slice(0, 120) }
    out.currency = best.a.currency ?? (/[₹]|\brs\b|\binr\b/i.test(text) ? 'INR' : /\$|\busd\b/i.test(text) ? 'USD' : null)
  }

  for (const [name, re] of CATEGORIES) {
    const i = lines.findIndex((l) => re.test(l))
    if (i >= 0) { out.category = { value: name, line: at(i), text: lines[i].slice(0, 120) }; break }
  }
  return out
}

// --- the vault --------------------------------------------------------------

const wordsOf = (s) => String(s ?? '').toLowerCase().normalize('NFKC').match(/[\p{L}\p{N}]+/gu) ?? []
const STOP = new Set(['the', 'a', 'an', 'my', 'of', 'for', 'to', 'find', 'show', 'me', 'what', 'did', 'i', 'spend', 'on', 'receipt', 'receipts', 'from', 'is', 'where', 'bill'])

/**
 * @param {object} o
 * @param {{ get(name: string): string | null, set(name: string, value: string): void }} o.keyStore
 *        a secret store (secrets.mjs `scopedVault`); the key never touches the data folder
 * @param {() => boolean} [o.enabled]
 * @param {(e: object) => void} [o.audit]   counts and ids, never document text
 */
export function createAdminVault({ dir = defaultVaultDir(), keyStore, enabled = () => true, audit = () => {}, now = Date.now } = {}) {
  let key = null
  const getKey = () => {
    if (key) return key
    if (!keyStore) throw new Error('The document vault needs the system secret store, and none is available, so it stays off.')
    let b64 = keyStore.get(KEY_NAME)
    if (!b64) {
      b64 = randomBytes(32).toString('base64')
      keyStore.set(KEY_NAME, b64)
    }
    key = Buffer.from(b64, 'base64')
    if (key.length !== 32) throw new Error('The vault key is damaged.')
    return key
  }
  const on = () => {
    if (!enabled()) throw new Error('The document vault is switched off.')
  }
  const indexFile = join(dir, 'records.enc')
  const docFile = (id) => join(dir, 'docs', `${id}.enc`)

  const readIndex = () => (existsSync(indexFile) ? JSON.parse(unseal(getKey(), readFileSync(indexFile)).toString('utf8')) : [])
  const writeIndex = (records) => {
    mkdirSync(dir, { recursive: true })
    const tmp = `${indexFile}.tmp`
    writeFileSync(tmp, seal(getKey(), Buffer.from(JSON.stringify(records))), { mode: 0o600 })
    renameSync(tmp, indexFile)
  }
  const publicRecord = (r) => { const { text: _text, ...rest } = r; return rest }

  const vault = {
    /** File one document. `buffer` for a file, or `text` for pasted email text. */
    ingest({ name = 'receipt.txt', buffer, text } = {}) {
      on()
      const ext = extname(String(name)).toLowerCase()
      const data = buffer ? Buffer.from(buffer) : Buffer.from(String(text ?? ''), 'utf8')
      if (!data.length) throw new Error('That document is empty.')
      if (data.length > MAX_BYTES) throw new Error('That document is too large for the vault.')
      const sha256 = createHash('sha256').update(data).digest('hex')
      const records = readIndex()
      const dup = records.find((r) => r.source.sha256 === sha256)
      if (dup) return { ...publicRecord(dup), duplicate: true }

      let body = ''
      let status = 'needs-confirm'
      let note = null
      if (buffer && IMAGE_EXTENSIONS.has(ext)) {
        status = 'needs-text'
        note = 'A photo is filed but not read yet: no on-device text reader is installed. Type or confirm the details.'
      } else if (buffer && DOCUMENT_EXTENSIONS.has(ext)) {
        const r = extractDocument(data, ext)
        body = r.text
        if (!body) { status = 'needs-text'; note = `No text could be read from this ${ext.slice(1).toUpperCase()} (${r.reason}).` }
      } else if (!buffer || TEXT_EXTENSIONS.has(ext)) {
        body = data.toString('utf8')
      } else {
        throw new Error(`The vault does not take ${ext || 'this kind of'} files.`)
      }
      body = body.replace(/\f/g, '\n').slice(0, MAX_TEXT_CHARS)

      const fields = body ? parseReceipt(body) : { vendor: null, date: null, total: null, currency: null, category: null }
      const id = `r_${sha256.slice(0, 12)}`
      const record = {
        id, status, note, filedAt: new Date(now()).toISOString(),
        source: { name: String(name).slice(0, 120), sha256, bytes: data.length },
        vendor: fields.vendor, date: fields.date, total: fields.total, currency: fields.currency, category: fields.category,
        obligation: body ? parseObligation(body) : null,
        text: body,
      }
      mkdirSync(join(dir, 'docs'), { recursive: true })
      writeFileSync(docFile(id), seal(getKey(), data), { mode: 0o600 })
      writeIndex([...records, record])
      audit({ kind: 'vault-ingest', id, status })
      return publicRecord(record)
    },

    /** The owner checks (or corrects) the fields; the record is then `confirmed`. */
    confirm(id, edits = {}) {
      on()
      const records = readIndex()
      const rec = records.find((r) => r.id === id)
      if (!rec) throw new Error('No such record.')
      const set = (k, v) => { rec[k] = { value: v, line: null, text: 'confirmed by you' } }
      if (edits.vendor != null) set('vendor', String(edits.vendor).slice(0, 80))
      if (edits.category != null) set('category', String(edits.category).slice(0, 40))
      if (edits.date != null) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(edits.date) || !ok(+edits.date.slice(0, 4), +edits.date.slice(5, 7), +edits.date.slice(8), '', false)) throw new Error('A date must be YYYY-MM-DD.')
        set('date', edits.date)
      } else if (rec.date) delete rec.date.ambiguous
      if (edits.total != null) {
        const n = Number(edits.total)
        if (!Number.isFinite(n) || n <= 0) throw new Error('A total must be a positive number.')
        set('total', n)
      }
      if (edits.due != null) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(edits.due) || !ok(+edits.due.slice(0, 4), +edits.due.slice(5, 7), +edits.due.slice(8), '', false)) throw new Error('A due date must be YYYY-MM-DD.')
        rec.obligation = { ...(rec.obligation ?? { kind: 'other', amount: null, autopay: null }), due: { value: edits.due, line: null, text: 'confirmed by you' } }
      } else if (rec.obligation?.due) delete rec.obligation.due.ambiguous
      if (edits.kind != null && rec.obligation) rec.obligation.kind = String(edits.kind).slice(0, 20)
      if (edits.currency != null) rec.currency = String(edits.currency).toUpperCase().slice(0, 3)
      rec.status = 'confirmed'
      writeIndex(records)
      audit({ kind: 'vault-confirm', id })
      return publicRecord(rec)
    },

    /** Find records by the words of a question, ranked, each with its source. */
    search(question, { k = DEFAULT_K } = {}) {
      on()
      const q = wordsOf(question).filter((w) => !STOP.has(w))
      if (!q.length) return { found: false, hits: [] }
      const hits = []
      for (const r of readIndex()) {
        const hay = new Set(wordsOf([r.vendor?.value, r.category?.value, r.date?.value, r.source.name, r.text].join(' ')))
        const strong = new Set(wordsOf([r.vendor?.value, r.category?.value].join(' ')))
        let score = 0
        for (const w of q) if (hay.has(w)) score += strong.has(w) ? 2 : 1
        if (score) hits.push({ score, record: publicRecord(r) })
      }
      hits.sort((a, b) => b.score - a.score || String(b.record.date?.value).localeCompare(String(a.record.date?.value)))
      const top = hits.slice(0, k).map((h) => h.record)
      audit({ kind: 'vault-search', hits: top.length })
      return { found: top.length > 0, hits: top }
    },

    list() { on(); return readIndex().map(publicRecord) },
    get(id) { on(); const r = readIndex().find((x) => x.id === id); return r ? publicRecord(r) : null },
    /** The original document, decrypted. */
    original(id) { on(); return unseal(getKey(), readFileSync(docFile(id))) },
    remove(id) {
      on()
      const records = readIndex()
      if (!records.some((r) => r.id === id)) return false
      rmSync(docFile(id), { force: true })
      writeIndex(records.filter((r) => r.id !== id))
      audit({ kind: 'vault-remove', id })
      return true
    },
    stats() {
      if (!existsSync(indexFile)) return { records: 0, needsConfirm: 0 }
      const rs = readIndex()
      return { records: rs.length, needsConfirm: rs.filter((r) => r.status !== 'confirmed').length }
    },
  }

  const registered = new Map()
  const tools = {
    server: VAULT_TOOL_SERVER,
    names: () => [...registered.keys()],
    /** Add a tool the brain may call. Read-only names only, and nothing the never-list refuses. */
    register(name, fn) {
      if (typeof name !== 'string' || typeof fn !== 'function') throw new Error('A tool needs a name and a function.')
      const rule = neverRuleFor(name) ?? neverRuleFor(`mcp__${VAULT_TOOL_SERVER}__${name}`)
      if (rule) throw new Error(`The vault cannot offer "${name}": ${rule.title} is on the never-list.`)
      if (!isReadName(name)) throw new Error(`The vault offers read-only tools; "${name}" does not begin with a read verb (find, list, get, ...).`)
      if (isVetoed(VAULT_TOOL_SERVER, name)) throw new Error(`The vault cannot offer "${name}": the name asks for an action, and the vault is read-only.`)
      registered.set(name, fn)
    },
    call: (name, args) => {
      const fn = registered.get(name)
      if (!fn) throw new Error('No such vault tool.')
      return fn(args)
    },
  }
  // What a brain reads is the redacted view, and each read is written down.
  tools.register('find_receipt', ({ question } = {}) => {
    const r = vault.search(question)
    const hits = r.hits.map(forBrain)
    audit({ kind: 'vault-brain-read', hits: hits.length })
    return { found: r.found, hits }
  })
  tools.register('list_receipts', () => {
    const records = vault.list().slice(-BRAIN_LIST_MAX).map(forBrain)
    audit({ kind: 'vault-brain-read', hits: records.length })
    return { records }
  })

  return Object.freeze({ ...vault, tools })
}

/** A record as a brain may see it: fields and their source lines, no document text. */
export function describe(r) {
  return {
    id: r.id, status: r.status, vendor: r.vendor?.value ?? null, date: r.date?.value ?? null,
    total: r.total?.value ?? null, currency: r.currency ?? null, category: r.category?.value ?? null,
    source: `${r.source.name}${r.total ? `, line ${r.total.line}` : ''}`,
  }
}

// Long digit runs (card, account, order and tax numbers) and email addresses.
const LONG_NUMBER = /\d(?:[ -]?\d){7,}|\d{6,}/g
const ADDRESS = /[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+/g
const DATE_LIKE = /^(?:20\d{2}-\d{2}-\d{2}|\d{2}-\d{2}-20\d{2})$/
const mask = (v) => (v == null ? null : redact(String(v)).text
  .replace(ADDRESS, '[email]')
  .replace(LONG_NUMBER, (m) => (DATE_LIKE.test(m) ? m : '[number]')))

/**
 * The only shape of a record a brain may receive (plan 08 data minimisation):
 * the read fields and where they came from, with secrets, long numbers and
 * addresses masked. Never the document text or the file itself.
 */
export function forBrain(r) {
  const d = describe(r)
  return { ...d, vendor: mask(d.vendor), category: mask(d.category), source: mask(d.source) }
}
