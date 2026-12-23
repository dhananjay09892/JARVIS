/**
 * The document vault's hands for the brain (plan 31, Q150), and its audit trail.
 *
 *   vaultServer(vault)        → an in-process MCP server with two reads
 *   vaultAuditEntry(event)    → the audit-log entry for a vault event
 *
 * The server is offered to the voice session only, and only while both the
 * vault and `JARVIS_ADMIN_VAULT_BRAIN` are on. Both are checked again on every
 * call, so switching either off takes effect at once. What comes back is the
 * redacted view (admin-vault.mjs `forBrain`), labelled as untrusted data: the
 * words on a receipt were written by somebody else. Reading it marks the
 * session private (taint.mjs treats every unlisted server that way).
 */
import { z } from 'zod'
import { VAULT_TOOL_SERVER } from './policy.mjs'
import { createSdkMcpServer, tool } from './sdk-server.mjs'
import { wrapUntrusted } from './untrusted.mjs'

/** A vault event (`{ kind: 'vault-ingest', id, status }`) as an audit entry. */
export function vaultAuditEntry(event) {
  const action = String(event?.kind ?? '').replace(/^vault-/, '')
  return {
    type: 'vault',
    actor: action === 'brain-read' ? 'voice' : 'system',
    action,
    recordId: event?.id,
    status: event?.status,
    hits: event?.hits,
  }
}

/** The two tool handlers, apart from the SDK so they can be tested directly. */
export function vaultToolHandlers(vault, allowed) {
  const run = (name, args) => {
    try {
      if (!allowed()) throw new Error('Reading receipts from the document vault is switched off.')
      return { content: [{ type: 'text', text: wrapUntrusted(JSON.stringify(vault().tools.call(name, args)), 'document vault') }] }
    } catch (err) {
      return { isError: true, content: [{ type: 'text', text: String(err?.message ?? err).slice(0, 200) }] }
    }
  }
  return {
    find_receipt: async ({ question } = {}) => run('find_receipt', { question }),
    list_receipts: async () => run('list_receipts', {}),
  }
}

export function vaultServer(vault, allowed) {
  const h = vaultToolHandlers(vault, allowed)
  return createSdkMcpServer({
    name: VAULT_TOOL_SERVER,
    version: '1.0.0',
    alwaysLoad: true,
    instructions:
      "The owner's filed receipts and warranties. Read-only: you cannot file, change, pay or send anything. " +
      'Say where each figure came from, and say when a record is not confirmed yet. Numbers marked [number] are hidden on purpose.',
    tools: [
      tool('find_receipt', "Find the owner's receipts, invoices and warranties by what they are about (shop, item, category, date).",
        { question: z.string().min(2).max(200) }, h.find_receipt),
      tool('list_receipts', "List the owner's most recently filed receipts and documents.", {}, h.list_receipts),
    ],
  })
}
