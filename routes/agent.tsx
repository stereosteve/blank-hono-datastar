import { google } from '@ai-sdk/google'
import { ServerSentEventGenerator } from '@starfederation/datastar-sdk/web'
import {
  convertToModelMessages,
  generateId,
  readUIMessageStream,
  tool,
  ToolLoopAgent,
  validateUIMessages,
  type InferUITools,
  type UIDataTypes,
  type UIMessage,
} from 'ai'
import { Hono } from 'hono'
import { z } from 'zod'
import { Layout } from './layout'
import { Markdown } from '../components/Markdown'

const tools = {
  getWeather: tool({
    description: 'Get the current weather for a location',
    inputSchema: z.object({
      location: z
        .string()
        .describe('The city and state, e.g. San Francisco, CA'),
    }),
    execute: async ({ location }) => {
      await new Promise((r) => setTimeout(r, Math.random() * 13_000))
      const conditions = ['sunny', 'cloudy', 'rainy', 'windy', 'snowy']
      const condition =
        conditions[Math.floor(Math.random() * conditions.length)]
      const temperature = Math.floor(Math.random() * 40) + 40
      return { location, temperature, condition }
    },
  }),
}

type MyUITools = InferUITools<typeof tools>
type MyUIMessage = UIMessage<unknown, UIDataTypes, MyUITools>
type MyUIMessagePart = MyUIMessage['parts'][number]

const app = new Hono()

const AgentChat = () => {
  return (
    <Layout title="Agent Chat">
      <div
        data-signals={JSON.stringify({
          messages: [],
          input: 'is it warmer in baltimore md or seattle washington?',
          thinking: false,
        })}
        style="max-width: 600px; margin: 0 auto;"
      >
        <h1>Chat</h1>
        <div
          id="messages"
          style="max-height: 400px; overflow-y: auto; border: 1px solid #ccc; padding: 10px; margin-bottom: 10px;"
        >
          <div data-text="$messages.length === 0 ? 'No messages yet' : ''"></div>
        </div>
        <div data-show="$thinking" style="padding: 10px; color: #666;">
          Thinking...
        </div>
        <form
          data-on:submit__prevent="@post('/agent/send')"
          style="display: flex; gap: 10px;"
        >
          <input
            type="text"
            data-bind="input"
            placeholder="Type a message..."
            value="what's the weather in atlanta ga?"
            style="flex: 1; padding: 8px;"
          />
          <button type="submit">Send</button>
        </form>
      </div>
    </Layout>
  )
}

app.get('/agent', (c) => {
  return c.html(<AgentChat />)
})

app.post('/agent/send', async (c) => {
  const data = await c.req.json()
  const messages = data.messages || []
  const input = data.input || ''

  if (!input.trim()) {
    return c.json({ error: 'Empty message' }, 400)
  }

  messages.push({
    id: generateId(),
    role: 'user',
    parts: [{ type: 'text', text: input }],
  })

  const validatedMessages = await validateUIMessages<MyUIMessage>({
    messages,
    tools,
  })
  const modelMessages = await convertToModelMessages(validatedMessages)

  console.log('MODEL', JSON.stringify(modelMessages, undefined, 2))

  return ServerSentEventGenerator.stream(async (sse) => {
    sse.patchSignals(JSON.stringify({ messages, input: '', thinking: true }))
    sse.patchElements(renderMessages(messages))

    const agent = new ToolLoopAgent({
      model: google('gemini-2.5-flash'),
      instructions: 'You are a helpful assistant.',
      tools,
    })
    const result = await agent.stream({
      messages: modelMessages,
    })

    const uiStream = readUIMessageStream({
      stream: result.toUIMessageStream({
        originalMessages: validatedMessages,
        async onFinish({ messages }) {
          console.log('------------------', messages)
          sse.patchSignals(JSON.stringify({ messages, thinking: false }))
        },
      }),
    })

    const sleep: UIMessage[] = []
    for await (const uiMessage of uiStream) {
      sse.patchElements(renderMessages([...messages, uiMessage]))
    }
  })
})

function renderMessages(messages: MyUIMessage[]) {
  return (
    <div
      id="messages"
      style="max-height: 400px; overflow-y: auto; border: 1px solid #ccc; padding: 10px; margin-bottom: 10px;"
    >
      {messages.map((m, idx) => (
        <div
          id={m.id || `m-${idx}`}
          style={`margin-bottom: 10px; padding: 8px; background: ${m.role === 'user' ? '#e3f2fd' : '#f5f5f5'}; border-radius: 4px;`}
        >
          <strong>{m.role === 'user' ? 'You' : 'AI'}:</strong>

          {m.parts.map((part) => (
            <MessagePart part={part} />
          ))}
        </div>
      ))}
    </div>
  ).toString()
}

function MessagePart({ part }: { part: MyUIMessagePart }) {
  switch (part.type) {
    case 'text':
      return <Markdown content={part.text} />
    case 'tool-getWeather':
      // details will loose it's open state as changes stream in...
      return (
        <details id={part.toolCallId} data-preserve-attr="open">
          <summary>
            Get Weather: {part.input?.location} - {part.state}
          </summary>
          <pre>{JSON.stringify(part.output, undefined, 2)}</pre>
        </details>
      )
  }
  return null
}

export const agentRoutes = app

// <Markdown content={m.content} />
