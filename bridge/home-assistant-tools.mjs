/**
 * The smart home's hands for the brain (plan 09): one read, no control.
 *
 *   homeServer(home, allowed)  → an in-process MCP server with `get_home_state`
 *
 * Offered to the voice session only, and only while both Home Assistant and
 * `JARVIS_HOME_ASSISTANT_BRAIN` are on; both are checked again on every call.
 * The client refuses anything not on the owner's allow-list. Device names come
 * from Home Assistant and its integrations, so the result is labelled untrusted.
 */
import { z } from 'zod'
import { HOME_TOOL_SERVER } from './policy.mjs'
import { createSdkMcpServer, tool } from './sdk-server.mjs'
import { wrapUntrusted } from './untrusted.mjs'

/** The tool handler, apart from the SDK so it can be tested directly. */
export function homeToolHandlers(home, allowed) {
  const refuse = (reason) => ({ isError: true, content: [{ type: 'text', text: String(reason).slice(0, 200) }] })
  return {
    get_home_state: async ({ entity } = {}) => {
      try {
        if (!allowed()) return refuse('Reading smart home devices is switched off.')
        const out = entity ? await home().state(entity) : await home().list()
        if (!out.ok) return refuse(out.reason)
        const devices = entity ? [out.entity] : out.entities
        return { content: [{ type: 'text', text: wrapUntrusted(JSON.stringify({ devices }), 'Home Assistant') }] }
      } catch {
        return refuse('Home Assistant could not be read.')
      }
    },
  }
}

export function homeServer(home, allowed) {
  const h = homeToolHandlers(home, allowed)
  return createSdkMcpServer({
    name: HOME_TOOL_SERVER,
    version: '1.0.0',
    alwaysLoad: true,
    instructions:
      "The state of the smart home devices the owner allowed. Read-only: you cannot switch, lock, open or change anything. " +
      'A device that is not listed is not available to you.',
    tools: [
      tool('get_home_state', 'Read the current state of the allowed smart home devices, or of one of them by entity name such as "light.kitchen".',
        { entity: z.string().max(140).optional() }, h.get_home_state),
    ],
  })
}
