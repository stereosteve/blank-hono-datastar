import { Hono } from 'hono'
import { ServerSentEventGenerator } from '@starfederation/datastar-sdk/web'
import { Layout } from './layout'
import {
  createAgentSession,
  SessionManager,
  type AgentSession,
} from '@mariozechner/pi-coding-agent'
import { EventEmitter } from 'events'
import { join } from 'path'
import { Markdown } from '../components/Markdown'

const app = new Hono()

type TimelineMessage = {
  id: string
  role: 'user' | 'assistant'
  sender: string
  content: string
  streaming?: boolean
  at: number
}

type TimelineEvent = {
  id: string
  label: string
  at: number
}

type ThreadState = {
  id: string
  emitter: EventEmitter
  session: AgentSession
  messages: TimelineMessage[]
  events: TimelineEvent[]
  participants: Set<string>
  currentAssistantId?: string
}

const threads = new Map<string, Promise<ThreadState>>()

function nowLabel(ts: number) {
  return new Date(ts).toLocaleTimeString()
}

function uid() {
  return crypto.randomUUID()
}

function threadSessionDir(threadId: string) {
  return join(
    process.cwd(),
    '.data',
    'pi-sessions',
    encodeURIComponent(threadId)
  )
}

function extractUserText(content: any): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((part) => (part?.type === 'text' ? part.text || '' : ''))
    .join('')
}

function parseUserSenderAndMessage(text: string): {
  sender: string
  content: string
} {
  const match = text.match(/^Message from (.+?):\s([\s\S]*)$/)
  if (!match) return { sender: 'User', content: text }
  const sender = (match[1] ?? '').trim() || 'User'
  const content = match[2] ?? ''
  return { sender, content }
}

function hydrateTimelineFromSession(state: ThreadState) {
  for (const msg of state.session.messages as any[]) {
    if (!msg) continue

    if (msg.role === 'user') {
      const raw = extractUserText(msg.content)
      if (!raw.trim()) continue
      const parsed = parseUserSenderAndMessage(raw)
      state.participants.add(parsed.sender)
      state.messages.push({
        id: uid(),
        role: 'user',
        sender: parsed.sender,
        content: parsed.content,
        at: typeof msg.timestamp === 'number' ? msg.timestamp : Date.now(),
      })
    }

    if (msg.role === 'assistant') {
      const text = extractMessageText(msg)
      if (!text.trim()) continue
      state.messages.push({
        id: uid(),
        role: 'assistant',
        sender: 'Pi',
        content: text,
        at: typeof msg.timestamp === 'number' ? msg.timestamp : Date.now(),
      })
    }
  }
}

async function getThreadState(threadId: string): Promise<ThreadState> {
  let existing = threads.get(threadId)
  if (existing) return existing

  const created = createThreadState(threadId)
  threads.set(threadId, created)
  return created
}

async function createThreadState(threadId: string): Promise<ThreadState> {
  const emitter = new EventEmitter()
  emitter.setMaxListeners(1000)

  const { session } = await createAgentSession({
    cwd: process.cwd(),
    sessionManager: SessionManager.continueRecent(
      process.cwd(),
      threadSessionDir(threadId)
    ),
  })

  const state: ThreadState = {
    id: threadId,
    emitter,
    session,
    messages: [],
    events: [],
    participants: new Set(),
  }

  hydrateTimelineFromSession(state)

  session.subscribe((event) => {
    switch (event.type) {
      case 'agent_start':
        state.events.push({ id: uid(), at: Date.now(), label: 'Agent started' })
        break
      case 'agent_end':
        state.events.push({
          id: uid(),
          at: Date.now(),
          label: 'Agent finished',
        })
        if (state.currentAssistantId) {
          const msg = state.messages.find(
            (m) => m.id === state.currentAssistantId
          )
          if (msg) msg.streaming = false
          state.currentAssistantId = undefined
        }
        break
      case 'tool_execution_start':
        state.events.push({
          id: uid(),
          at: Date.now(),
          label: `Tool start: ${event.toolName}`,
        })
        break
      case 'tool_execution_end':
        state.events.push({
          id: uid(),
          at: Date.now(),
          label: `Tool end: ${event.toolName}${event.isError ? ' (error)' : ''}`,
        })
        break
      case 'message_update': {
        if (event.assistantMessageEvent.type !== 'text_delta') break
        const delta = event.assistantMessageEvent.delta
        if (!delta) break

        if (!state.currentAssistantId) {
          const id = uid()
          state.currentAssistantId = id
          state.messages.push({
            id,
            role: 'assistant',
            sender: 'Pi',
            content: '',
            streaming: true,
            at: Date.now(),
          })
        }

        const msg = state.messages.find(
          (m) => m.id === state.currentAssistantId
        )
        if (msg) {
          msg.content += delta
          msg.streaming = true
        }
        break
      }
      case 'message_end': {
        const message = event.message as any
        if (message?.role !== 'assistant') break

        const finalContent = extractMessageText(message)
        if (state.currentAssistantId) {
          const msg = state.messages.find(
            (m) => m.id === state.currentAssistantId
          )
          if (msg) {
            msg.content = finalContent || msg.content
            msg.streaming = false
          }
          state.currentAssistantId = undefined
        } else if (finalContent.trim()) {
          state.messages.push({
            id: uid(),
            role: 'assistant',
            sender: 'Pi',
            content: finalContent,
            streaming: false,
            at: Date.now(),
          })
        }
        break
      }
    }

    broadcast(state)
  })

  state.events.push({
    id: uid(),
    at: Date.now(),
    label: state.session.sessionFile
      ? `Thread '${threadId}' ready (${state.messages.length} restored messages)`
      : `Thread '${threadId}' ready`,
  })

  return state
}

function extractMessageText(message: any): string {
  const content = message?.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''

  return content
    .map((part: any) => {
      if (!part) return ''
      if (part.type === 'text') return part.text || ''
      if (part.type === 'thinking') return ''
      if (part.type === 'toolCall') {
        return `\n[tool call: ${part.name}]\n`
      }
      if (typeof part.text === 'string') return part.text
      return ''
    })
    .join('')
}

function renderMessages(state: ThreadState) {
  return (
    <div
      id="pi-messages"
      style="display: flex; flex-direction: column; gap: 10px;"
    >
      {state.messages.length === 0 ? (
        <div style="color: #666;">No messages yet.</div>
      ) : (
        state.messages.map((m) => (
          <div
            style={`padding: 10px; border-radius: 6px; background: ${m.role === 'user' ? '#e8f5e9' : '#f5f5f5'}; border: 1px solid #ddd;`}
          >
            <div style="font-size: 12px; color: #666; margin-bottom: 6px;">
              <strong>{m.sender}</strong> • {nowLabel(m.at)}
              {m.streaming ? ' • typing…' : ''}
            </div>
            {m.role === 'assistant' ? (
              <Markdown content={m.content} />
            ) : (
              <div style="white-space: pre-wrap;">{m.content}</div>
            )}
          </div>
        ))
      )}
    </div>
  ).toString()
}

function renderEvents(state: ThreadState) {
  return (
    <div
      id="pi-events"
      style="border: 1px solid #ddd; border-radius: 6px; padding: 10px; max-height: 180px; overflow-y: auto;"
    >
      {state.events.slice(-20).map((e) => (
        <div style="font-size: 12px; color: #666; margin-bottom: 4px;">
          {nowLabel(e.at)} — {e.label}
        </div>
      ))}
    </div>
  ).toString()
}

function renderParticipants(state: ThreadState) {
  return (
    <div id="pi-participants" style="font-size: 13px; color: #444;">
      Participants:{' '}
      {state.participants.size > 0
        ? Array.from(state.participants).join(', ')
        : 'none yet'}
    </div>
  ).toString()
}

function renderStatus(state: ThreadState) {
  return (
    <div
      id="pi-status"
      style="font-size: 13px; color: #444; margin-bottom: 8px;"
    >
      {state.session.isStreaming ? 'Agent is working…' : 'Agent is idle'}
    </div>
  ).toString()
}

function broadcast(state: ThreadState) {
  state.emitter.emit('update')
}

function patchAll(stream: any, state: ThreadState) {
  stream.patchElements(renderStatus(state))
  stream.patchElements(renderParticipants(state))
  stream.patchElements(renderMessages(state))
  stream.patchElements(renderEvents(state))
}

const ThreadView = ({ thread }: { thread: string }) => {
  return (
    <Layout title={`pi/${thread}`}>
      <div style="max-width: 900px; margin: 20px auto; font-family: sans-serif;">
        <h1>Pi Thread: {thread}</h1>

        <div id="pi-status">Connecting…</div>
        <div id="pi-participants" style="margin-bottom: 10px;">
          Participants: none yet
        </div>

        <form
          id="pi-form"
          style="display: flex; gap: 8px; margin-bottom: 12px;"
        >
          <input
            id="pi-name"
            placeholder="Your name (required first message)"
            style="padding: 8px; width: 220px;"
          />
          <input
            id="pi-input"
            placeholder="Message"
            style="padding: 8px; flex: 1;"
          />
          <button type="submit">Send</button>
        </form>

        <div id="pi-error" style="min-height: 20px; color: #b71c1c;"></div>

        <h3>Conversation</h3>
        <div
          id="pi-messages"
          style="display: flex; flex-direction: column; gap: 10px;"
        >
          Loading…
        </div>

        <h3 style="margin-top: 20px;">Agent activity</h3>
        <div id="pi-events">Loading…</div>

        <div data-init={`@get('/pi/${thread}/stream')`} />

        <script
          dangerouslySetInnerHTML={{
            __html: `
(() => {
  const thread = ${JSON.stringify(thread)};
  const nameKey = 'pi:name:' + thread;
  const form = document.getElementById('pi-form');
  const nameInput = document.getElementById('pi-name');
  const input = document.getElementById('pi-input');
  const errorEl = document.getElementById('pi-error');

  const savedName = localStorage.getItem(nameKey) || '';
  if (savedName) nameInput.value = savedName;

  form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = (nameInput?.value || '').trim();
    const text = (input?.value || '').trim();

    if (!name) {
      errorEl.textContent = 'Please tell everyone your name before sending your first message.';
      return;
    }
    if (!text) {
      errorEl.textContent = 'Message cannot be empty.';
      return;
    }

    errorEl.textContent = '';

    try {
      const res = await fetch('/pi/' + encodeURIComponent(thread) + '/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, input: text }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        errorEl.textContent = data?.error || 'Failed to send message.';
        return;
      }

      localStorage.setItem(nameKey, name);
      input.value = '';
    } catch (err) {
      errorEl.textContent = err instanceof Error ? err.message : 'Failed to send message.';
    }
  });
})();
            `,
          }}
        />
      </div>
    </Layout>
  )
}

app.get('/pi/:thread', (c) => {
  const thread = c.req.param('thread')
  return c.html(<ThreadView thread={thread} />)
})

app.get('/pi/:thread/stream', async (c) => {
  const thread = c.req.param('thread')
  const state = await getThreadState(thread)

  let handler = () => {}

  return ServerSentEventGenerator.stream(
    async (stream) => {
      handler = () => patchAll(stream, state)
      state.emitter.on('update', handler)
      patchAll(stream, state)
    },
    {
      keepalive: true,
      onAbort() {
        state.emitter.off('update', handler)
      },
    }
  )
})

app.post('/pi/:thread/send', async (c) => {
  const thread = c.req.param('thread')
  const state = await getThreadState(thread)

  const body = await c.req.json().catch(() => ({}))
  const name = String(body?.name || '').trim()
  const input = String(body?.input || '').trim()

  if (!name) {
    return c.json({ error: 'Please provide your name first.' }, 400)
  }
  if (!input) {
    return c.json({ error: 'Message cannot be empty.' }, 400)
  }

  state.participants.add(name)
  state.messages.push({
    id: uid(),
    role: 'user',
    sender: name,
    content: input,
    at: Date.now(),
  })
  state.events.push({
    id: uid(),
    at: Date.now(),
    label: `${name} sent a message`,
  })
  broadcast(state)

  try {
    const textForAgent = `Message from ${name}: ${input}`
    if (state.session.isStreaming) {
      await state.session.sendUserMessage(textForAgent, {
        deliverAs: 'followUp',
      })
      state.events.push({
        id: uid(),
        at: Date.now(),
        label: 'Message queued as follow-up',
      })
      broadcast(state)
    } else {
      await state.session.sendUserMessage(textForAgent)
    }

    return c.json({ ok: true })
  } catch (error) {
    state.events.push({
      id: uid(),
      at: Date.now(),
      label: `Error: ${error instanceof Error ? error.message : 'unknown error'}`,
    })
    broadcast(state)
    return c.json(
      {
        error:
          error instanceof Error ? error.message : 'Failed to send message',
      },
      500
    )
  }
})

export const piRoutes = app
