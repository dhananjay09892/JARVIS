/**
 * How often a renewal or due date, and the amount that goes with it, are read
 * correctly on the synthetic labelled set (plan 31 metric: 95 % or better).
 * Shown in Diagnostics. Invented documents are not real ones, so every date
 * still waits to be confirmed.
 */
import { parseObligation } from './admin-obligations.mjs'
import { OBLIGATION_CORPUS } from './fixtures/obligation-corpus.mjs'
import { ACCURACY_TARGET } from './admin-vault-accuracy.mjs'

export function obligationAccuracy(corpus = OBLIGATION_CORPUS) {
  let dates = 0
  let amounts = 0
  const misses = []
  for (const c of corpus) {
    const o = parseObligation(c.text)
    const date = (o?.due.value ?? null) === c.due
    const amount = (o?.amount?.value ?? null) === c.amount
    if (date) dates++
    if (amount) amounts++
    if (!date || !amount) misses.push({ id: c.id, date, amount })
  }
  const pct = (n) => (corpus.length ? Math.round((n / corpus.length) * 1000) / 10 : 0)
  return { documents: corpus.length, date: pct(dates), amount: pct(amounts), target: ACCURACY_TARGET, misses }
}
