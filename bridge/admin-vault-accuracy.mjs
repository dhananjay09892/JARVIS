/**
 * How often the vault reads the date and the total of a receipt correctly, on
 * the synthetic labelled set (plan 31 metric: 95 % or better). Shown in
 * Diagnostics. A score on invented documents says nothing about a blurred or
 * unusual one, which is why every record still waits to be confirmed.
 */
import { parseReceipt } from './admin-vault.mjs'
import { RECEIPT_CORPUS } from './fixtures/receipt-corpus.mjs'

export const ACCURACY_TARGET = 95

export function receiptAccuracy(corpus = RECEIPT_CORPUS) {
  let dates = 0
  let totals = 0
  const misses = []
  for (const c of corpus) {
    const r = parseReceipt(c.text)
    const date = (r.date?.value ?? null) === c.date
    const total = (r.total?.value ?? null) === c.total
    if (date) dates++
    if (total) totals++
    if (!date || !total) misses.push({ id: c.id, date, total })
  }
  const pct = (n) => (corpus.length ? Math.round((n / corpus.length) * 1000) / 10 : 0)
  return { documents: corpus.length, date: pct(dates), total: pct(totals), target: ACCURACY_TARGET, misses }
}
