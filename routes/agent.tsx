import { Hono } from 'hono'
import { Layout } from './layout'
import { ServerSentEventGenerator } from '@starfederation/datastar-sdk/web'
import { Markdown } from '../components/Markdown'
import { streamText, tool } from 'ai'
import { z } from 'zod'
import { google } from '@ai-sdk/google'

const app = new Hono()

const AgentChat = () => {
  return (
    <Layout title="Agent Chat">
      <div
        data-signals={JSON.stringify({
          messages: [],
          input: '',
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

  messages.push({ role: 'user', content: input })

  return ServerSentEventGenerator.stream(async (stream) => {
    stream.patchSignals(JSON.stringify({ messages, input: '', thinking: true }))
    stream.patchElements(renderMessages(messages))

    const result = streamText({
      model: google('gemini-2.5-flash'),
      messages: messages.map((m: { role: string; content: string }) => ({
        role: m.role as 'user' | 'assistant',
        content: m.content,
      })),
      tools: {
        getWeather: tool({
          description: 'Get the current weather for a location',
          inputSchema: z.object({
            location: z
              .string()
              .describe('The city and state, e.g. San Francisco, CA'),
          }),
          execute: async ({ location }) => {
            const conditions = ['sunny', 'cloudy', 'rainy', 'windy', 'snowy']
            const condition =
              conditions[Math.floor(Math.random() * conditions.length)]
            const temperature = Math.floor(Math.random() * 40) + 40
            return { location, temperature, condition }
          },
        }),
      },
    })

    let assistantContent = ''
    for await (const chunk of result.fullStream) {
      console.log(chunk)
      switch (chunk.type) {
        case 'text-delta':
          assistantContent += chunk.text
          break

        case 'finish':
          break

        // case 'tool-call':
        case 'tool-result':
          messages.push({
            role: 'assistant',
            content: renderJsonMarkdown({
              tool: chunk.toolName,
              input: chunk.input,
              output: chunk.output,
            }),
          })
          break
      }

      const updatedMessages = [...messages]
      if (assistantContent) {
        updatedMessages.push({ role: 'assistant', content: assistantContent })
      }

      stream.patchSignals(
        JSON.stringify({
          messages: updatedMessages,
          input: '',
          thinking: false,
        })
      )
      stream.patchElements(renderMessages(updatedMessages))
    }
  })
})

function renderMessages(messages: { role: string; content: string }[]) {
  return (
    <div
      id="messages"
      style="max-height: 400px; overflow-y: auto; border: 1px solid #ccc; padding: 10px; margin-bottom: 10px;"
    >
      {messages.map((m) => (
        <div
          style={`margin-bottom: 10px; padding: 8px; background: ${m.role === 'user' ? '#e3f2fd' : '#f5f5f5'}; border-radius: 4px;`}
        >
          <strong>{m.role === 'user' ? 'You' : 'AI'}:</strong>
          <Markdown content={m.content} />
        </div>
      ))}
    </div>
  ).toString()
}

function renderJsonMarkdown(obj: any) {
  return '```json \n' + JSON.stringify(obj, undefined, 2) + ' \n```'
}

export const agentRoutes = app
