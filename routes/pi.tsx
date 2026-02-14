import { Hono } from 'hono'
import { getCookie, setCookie } from 'hono/cookie'
import { ServerSentEventGenerator } from '@starfederation/datastar-sdk/web'
import { Layout } from './layout'
import {
  createAgentSession,
  SessionManager,
  type AgentSession,
  type ToolDefinition,
} from '@mariozechner/pi-coding-agent'
import { Type } from '@sinclair/typebox'
import type { AgentMessage } from '@mariozechner/pi-agent-core'
import { EventEmitter } from 'events'
import { join } from 'path'
import { Markdown } from '../components/Markdown'

const app = new Hono()

type TimelineMessage = {
  id: string
  role: 'user' | 'assistant'
  sender: string
  content: string | any[]
  streaming?: boolean
  at: number
}

type TimelineEvent = {
  id: string
  label: string
  at: number
}

type ToolExecutionState = {
  toolCallId: string
  toolName: string
  args?: any
  status: 'busy' | 'finished'
  partialResult?: any
  result?: any
  isError?: boolean
  updatedAt: number
}

type ThreadState = {
  id: string
  emitter: EventEmitter
  session: AgentSession
  messages: TimelineMessage[]
  events: TimelineEvent[]
  participants: Set<string>
  toolExecutions: Map<string, ToolExecutionState>
  currentAssistantId?: string
}

const threads = new Map<string, Promise<ThreadState>>()

const getWeatherTool: ToolDefinition = {
  name: 'get_weather',
  label: 'Get Weather',
  description: 'Get the current weather for a city',
  parameters: Type.Object({
    city: Type.String({ description: 'City name, e.g. Boston' }),
  }),
  execute: async (_toolCallId, params: any) => {
    await new Promise((r) => setTimeout(r, 3000))
    const conditions = ['sunny', 'cloudy', 'rainy', 'windy', 'snowy']
    const condition = conditions[Math.floor(Math.random() * conditions.length)]
    const temperatureF = Math.floor(Math.random() * 45) + 35

    return {
      content: [
        {
          type: 'text',
          text: `Simulated weather for ${params.city}: ${temperatureF}°F and ${condition}.`,
        },
      ],
      details: {
        city: params.city,
        condition,
        temperatureF,
        simulated: true,
      },
    }
  },
}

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
  for (const msg of state.session.messages) {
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
      const assistantContent = extractAssistantContent(msg)
      if (typeof assistantContent === 'string' && !assistantContent.trim()) {
        continue
      }
      if (Array.isArray(assistantContent) && assistantContent.length === 0) {
        continue
      }
      state.messages.push({
        id: uid(),
        role: 'assistant',
        sender: 'Pi',
        content: assistantContent,
        at: typeof msg.timestamp === 'number' ? msg.timestamp : Date.now(),
      })
    }

    if (msg.role === 'toolResult') {
      const toolCallId = String((msg as any).toolCallId || '')
      if (!toolCallId) continue
      state.toolExecutions.set(toolCallId, {
        toolCallId,
        toolName: String((msg as any).toolName || 'unknown'),
        status: 'finished',
        result: {
          content: (msg as any).content,
          details: (msg as any).details,
        },
        isError: Boolean((msg as any).isError),
        updatedAt:
          typeof msg.timestamp === 'number' ? msg.timestamp : Date.now(),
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
    customTools: [getWeatherTool],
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
    toolExecutions: new Map(),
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
      case 'tool_execution_start': {
        state.toolExecutions.set(event.toolCallId, {
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          args: event.args,
          status: 'busy',
          updatedAt: Date.now(),
        })
        state.events.push({
          id: uid(),
          at: Date.now(),
          label: `Tool start: ${event.toolName}`,
        })
        break
      }
      case 'tool_execution_update': {
        const existing = state.toolExecutions.get(event.toolCallId)
        state.toolExecutions.set(event.toolCallId, {
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          args: event.args,
          status: 'busy',
          partialResult: event.partialResult,
          result: existing?.result,
          isError: existing?.isError,
          updatedAt: Date.now(),
        })
        break
      }
      case 'tool_execution_end': {
        const existing = state.toolExecutions.get(event.toolCallId)
        state.toolExecutions.set(event.toolCallId, {
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          args: existing?.args,
          status: 'finished',
          partialResult: existing?.partialResult,
          result: event.result,
          isError: event.isError,
          updatedAt: Date.now(),
        })
        state.events.push({
          id: uid(),
          at: Date.now(),
          label: `Tool end: ${event.toolName}${event.isError ? ' (error)' : ''}`,
        })
        break
      }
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
          const currentText = assistantContentToText(msg.content)
          msg.content = currentText + delta
          msg.streaming = true
        }
        break
      }
      case 'message_end': {
        const message = event.message
        if (message?.role !== 'assistant') break

        const finalContent = extractAssistantContent(message)
        const finalText = assistantContentToText(finalContent)
        if (state.currentAssistantId) {
          const msg = state.messages.find(
            (m) => m.id === state.currentAssistantId
          )
          if (msg) {
            msg.content =
              (Array.isArray(finalContent) && finalContent.length > 0) ||
              (typeof finalContent === 'string' && finalContent.trim())
                ? finalContent
                : msg.content
            msg.streaming = false
          }
          state.currentAssistantId = undefined
        } else if (
          Array.isArray(finalContent)
            ? finalContent.length > 0
            : finalText.trim()
        ) {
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

function extractAssistantContent(message: AgentMessage): string | any[] {
  if (!('content' in message)) return ''
  const { content } = message
  if (typeof content === 'string') return content
  if (Array.isArray(content)) return content
  return ''
}

function assistantContentToText(content: string | any[]): string {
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

function extractMessageText(message: AgentMessage): string {
  return assistantContentToText(extractAssistantContent(message))
}

function parseMaybeJson(value: any): any {
  if (value == null) return undefined
  if (typeof value === 'object') return value
  if (typeof value !== 'string') return undefined
  try {
    return JSON.parse(value)
  } catch {
    return undefined
  }
}

function renderJson(value: any) {
  if (value == null) return <div style="color: #777;">none</div>
  return (
    <pre style="margin: 6px 0 0; padding: 8px; background: #fafafa; border: 1px solid #eee; border-radius: 4px; white-space: pre-wrap;">
      {JSON.stringify(value, null, 2)}
    </pre>
  )
}

function renderToolResult(result: any, isError?: boolean) {
  if (!result) return <div style="color: #777;">No result yet.</div>

  const content = Array.isArray(result?.content)
    ? result.content
        .map((part: any) =>
          part?.type === 'text' ? String(part.text || '') : ''
        )
        .join('')
        .trim()
    : ''

  return (
    <div
      style={`margin-top: 8px; padding: 8px; border: 1px solid ${isError ? '#ffcdd2' : '#d8ead8'}; background: ${isError ? '#ffebee' : '#f3fbf3'}; border-radius: 6px;`}
    >
      <div style="font-weight: 600; font-size: 13px;">
        {isError ? 'Tool result (error)' : 'Tool result'}
      </div>
      {content ? (
        <div style="white-space: pre-wrap; font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 12px; margin-top: 6px;">
          {content}
        </div>
      ) : null}
      {result?.details ? (
        <div style="margin-top: 6px;">
          <strong style="font-size: 12px;">details</strong>
          {renderJson(result.details)}
        </div>
      ) : null}
    </div>
  )
}

function getToolExecutionForPart(state: ThreadState, part: any) {
  const toolCallId = String(part?.id || '')
  if (!toolCallId) return undefined
  return state.toolExecutions.get(toolCallId)
}

function renderToolStatusBadge(
  status: 'busy' | 'finished' | 'pending',
  isError?: boolean
) {
  if (status === 'busy') {
    return (
      <span style="margin-left: 8px; font-size: 12px; color: #8a6d00;">
        ⏳ busy
      </span>
    )
  }
  if (status === 'finished') {
    return (
      <span
        style={`margin-left: 8px; font-size: 12px; color: ${isError ? '#b71c1c' : '#1b5e20'};`}
      >
        {isError ? '❌ finished (error)' : '✅ finished'}
      </span>
    )
  }
  return (
    <span style="margin-left: 8px; font-size: 12px; color: #777;">
      … pending
    </span>
  )
}

function renderWeatherToolCall(part: any, state: ThreadState) {
  const args = parseMaybeJson(part.arguments) || {}
  const partial = parseMaybeJson(part.partialJson) || {}
  const execution = getToolExecutionForPart(state, part)

  const city =
    args.city || partial.city || execution?.args?.city || 'Unknown city'
  const resultDetails = execution?.result?.details || {}
  const temperature = resultDetails.temperatureF ?? partial.temperatureF
  const condition = resultDetails.condition ?? partial.condition

  const status: 'busy' | 'finished' | 'pending' = execution?.status || 'pending'

  return (
    <div style="margin-top: 8px; padding: 10px; border: 1px solid #d6e9ff; background: #f2f8ff; border-radius: 6px;">
      <div style="font-weight: 600;">
        🌤️ Weather tool
        {renderToolStatusBadge(status, execution?.isError)}
      </div>
      <div style="font-size: 13px; color: #2c3e50; margin-top: 4px;">
        City: <strong>{city}</strong>
        {typeof temperature === 'number' ? ` • ${temperature}°F` : ''}
        {condition ? ` • ${condition}` : ''}
      </div>
      {execution?.status === 'busy' && execution.partialResult
        ? renderToolResult(execution.partialResult)
        : null}
      {execution?.status === 'finished'
        ? renderToolResult(execution.result, execution.isError)
        : null}
    </div>
  )
}

function renderGenericToolCall(part: any, state: ThreadState) {
  const execution = getToolExecutionForPart(state, part)
  const status: 'busy' | 'finished' | 'pending' = execution?.status || 'pending'

  return (
    <details style="margin-top: 8px; border: 1px solid #ddd; border-radius: 6px; padding: 8px; background: #fff;">
      <summary style="cursor: pointer;">
        Tool: <strong>{part.name || 'unknown'}</strong>
        {renderToolStatusBadge(status, execution?.isError)}
      </summary>
      <div style="margin-top: 8px; font-size: 13px;">
        <div>
          <strong>Arguments</strong>
          {renderJson(parseMaybeJson(part.arguments) ?? part.arguments)}
        </div>
        <div style="margin-top: 8px;">
          <strong>partialJson</strong>
          {renderJson(parseMaybeJson(part.partialJson) ?? part.partialJson)}
        </div>
        {execution?.status === 'busy' && execution.partialResult ? (
          <div style="margin-top: 8px;">
            {renderToolResult(execution.partialResult)}
          </div>
        ) : null}
        {execution?.status === 'finished' ? (
          <div style="margin-top: 8px;">
            {renderToolResult(execution.result, execution.isError)}
          </div>
        ) : null}
      </div>
    </details>
  )
}

function renderAssistantContent(content: string | any[], state: ThreadState) {
  if (typeof content === 'string') {
    return <Markdown content={content} />
  }

  if (!Array.isArray(content)) {
    return <div style="white-space: pre-wrap;">{String(content || '')}</div>
  }

  return (
    <div style="display: flex; flex-direction: column; gap: 8px;">
      {content.map((part: any, index: number) => {
        if (!part) return <div key={`part-${index}`}></div>
        if (part.type === 'text') {
          return <Markdown key={`part-${index}`} content={part.text || ''} />
        }
        if (part.type === 'thinking') return null
        if (part.type === 'toolCall') {
          if (part.name === 'get_weather') {
            return (
              <div key={`part-${index}`}>
                {renderWeatherToolCall(part, state)}
              </div>
            )
          }
          return (
            <div key={`part-${index}`}>
              {renderGenericToolCall(part, state)}
            </div>
          )
        }
        if (typeof part.text === 'string') {
          return (
            <div key={`part-${index}`} style="white-space: pre-wrap;">
              {part.text}
            </div>
          )
        }
        return <div key={`part-${index}`}>{renderJson(part)}</div>
      })}
    </div>
  )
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
              renderAssistantContent(m.content, state)
            ) : (
              <div style="white-space: pre-wrap;">{String(m.content)}</div>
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

async function dispatchUserMessageToAgent(
  state: ThreadState,
  name: string,
  input: string
) {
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
  } catch (error) {
    state.events.push({
      id: uid(),
      at: Date.now(),
      label: `Error: ${error instanceof Error ? error.message : 'unknown error'}`,
    })
    broadcast(state)
  }
}

const NamePromptView = ({
  thread,
  error,
}: {
  thread: string
  error?: string
}) => {
  return (
    <Layout title={`pi/${thread} - set name`}>
      <div style="max-width: 520px; margin: 40px auto; font-family: sans-serif;">
        <h1>Welcome to Pi Thread: {thread}</h1>
        <p>Please tell us your name before joining this thread.</p>

        <form
          method="post"
          action={`/pi/${thread}/name`}
          style="display: flex; gap: 8px; margin-top: 16px;"
        >
          <input
            name="name"
            placeholder="Your name"
            style="padding: 8px; flex: 1;"
          />
          <button type="submit">Continue</button>
        </form>

        <div style="min-height: 20px; color: #b71c1c; margin-top: 10px;">
          {error || ''}
        </div>
      </div>
    </Layout>
  )
}

const ThreadView = ({
  thread,
  currentName,
}: {
  thread: string
  currentName: string
}) => {
  return (
    <Layout title={`pi/${thread}`}>
      <div
        style="max-width: 900px; margin: 20px auto; font-family: sans-serif;"
        data-signals={JSON.stringify({ input: '', error: '' })}
      >
        <h1>Pi Thread: {thread}</h1>
        <div style="font-size: 13px; color: #444; margin-bottom: 10px;">
          You are: <strong>{currentName}</strong>
        </div>

        <div id="pi-status">Connecting…</div>
        <div id="pi-participants" style="margin-bottom: 10px;">
          Participants: none yet
        </div>

        <form
          id="pi-form"
          data-on:submit__prevent={`@post('/pi/${thread}/send')`}
          style="display: flex; gap: 8px; margin-bottom: 12px;"
        >
          <input
            id="pi-input"
            data-bind="input"
            placeholder="Message"
            style="padding: 8px; flex: 1;"
          />
          <button type="submit">Send</button>
        </form>

        <div
          id="pi-error"
          style="min-height: 20px; color: #b71c1c;"
          data-text="$error"
        ></div>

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
      </div>
    </Layout>
  )
}

app.get('/pi/:thread', (c) => {
  const thread = c.req.param('thread')
  const error = c.req.query('error')
  const currentName = String(getCookie(c, 'pi_user_name') || '').trim()
  if (!currentName) {
    return c.html(<NamePromptView thread={thread} error={error} />)
  }
  return c.html(<ThreadView thread={thread} currentName={currentName} />)
})

app.post('/pi/:thread/name', async (c) => {
  const thread = c.req.param('thread')
  const body = await c.req.parseBody()
  const name = String(body?.name || '').trim()

  if (!name) {
    return c.redirect(
      `/pi/${encodeURIComponent(thread)}?error=${encodeURIComponent('Name is required.')}`
    )
  }

  setCookie(c, 'pi_user_name', name, {
    path: '/',
    maxAge: 60 * 60 * 24 * 365,
    sameSite: 'Lax',
    httpOnly: false,
  })

  return c.redirect(`/pi/${encodeURIComponent(thread)}`)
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
  const name = String(getCookie(c, 'pi_user_name') || '').trim()
  const input = String(body?.input || '').trim()

  if (!name) {
    return ServerSentEventGenerator.stream(async (stream) => {
      stream.patchSignals(
        JSON.stringify({
          error: 'Name is not set. Refresh and set your name first.',
        })
      )
    })
  }

  if (!input) {
    return ServerSentEventGenerator.stream(async (stream) => {
      stream.patchSignals(
        JSON.stringify({
          error: 'Message cannot be empty.',
        })
      )
    })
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

  dispatchUserMessageToAgent(state, name, input)

  return ServerSentEventGenerator.stream(async (stream) => {
    stream.patchSignals(
      JSON.stringify({
        input: '',
        error: '',
      })
    )
  })
})

export const piRoutes = app
