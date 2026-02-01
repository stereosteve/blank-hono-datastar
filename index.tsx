import { Hono } from 'hono'
import type { FC } from 'hono/jsx'
import { ServerSentEventGenerator } from '@starfederation/datastar-sdk/web'
import { streamText } from 'ai'
import { google } from '@ai-sdk/google'
import { marked } from 'marked'
import { filesRoutes } from './routes/files'

const app = new Hono()

const Layout: FC = (props) => {
  return (
    <html>
      <head>
        <title>{props.title || 'wip'}</title>
        <script
          type="module"
          src="https://cdn.jsdelivr.net/gh/starfederation/datastar@1.0.0-RC.7/bundles/datastar.js"
        ></script>
      </head>
      <body>{props.children}</body>
    </html>
  )
}

const View = () => {
  return (
    <Layout title="home">
      <h1>home</h1>
      <div id="hal" style="max-height: 400px; overflow-y: auto;">
        todo
      </div>
      <button data-on:click="@get('/poem')">
        Open the pod bay doors, HAL.
      </button>
      <button data-on:click="@get('/simulate')">Simulate</button>
    </Layout>
  )
}

app.get('/', (c) => {
  return c.html(<View />)
})

app.get('/live', (c) => {
  return ServerSentEventGenerator.stream(
    async (stream) => {
      stream.patchElements(`<div id="hal">Hello ${new Date()}</div>`)

      const x = setInterval(() => {
        try {
          const upd = `<div id="hal">boop ${new Date()}</div>`
          console.log(upd)
          stream.patchElements(upd)
        } catch (e) {
          clearInterval(x)
        }
      }, 1000)
    },
    { keepalive: true }
  )
})

app.get('/poem', async (c) => {
  const result = streamText({
    model: google('gemini-2.5-flash'),
    prompt: `
    Write an essay about the complete history of the roman empire.
    Describe all the emperors and the important battles.
    Include lore.
    Format in Markdown.
     `,
  })

  return ServerSentEventGenerator.stream(async (stream) => {
    let content = ''
    for await (const chunk of result.textStream) {
      content += chunk
      stream.patchElements(`<div id="hal">${marked.parse(content)}</div>`)
    }

    Bun.write('roman_empire.md', await result.text)
  })
})

const ChatView = () => {
  return (
    <Layout title="Chat">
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
          data-on:submit__prevent="@post('/chat/send')"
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

app.get('/chat', (c) => {
  return c.html(<ChatView />)
})

app.post('/chat/send', async (c) => {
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
    })

    let assistantContent = ''
    for await (const chunk of result.textStream) {
      assistantContent += chunk
      const updatedMessages = [
        ...messages,
        { role: 'assistant', content: assistantContent },
      ]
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

app.get('/simulate', async (c) => {
  const file = Bun.file('roman_empire.md')
  const text = await file.text()
  const words = text.split(/(\s+)/)

  return ServerSentEventGenerator.stream(async (stream) => {
    let content = ''
    for (const word of words) {
      content += word
      const el = (
        <div id="hal">
          <hr />
          <Markdown content={content} />
          <hr />
        </div>
      )
      stream.patchElements(el.toString())
      await Bun.sleep(20)
    }
  })
})

function Markdown({ content }: { content: string }) {
  return (
    <div
      dangerouslySetInnerHTML={{ __html: marked.parse(content) as string }}
    />
  )
}

app.route('', filesRoutes)

const port = process.env.PORT || '4121'

export default {
  port,
  fetch: app.fetch,
  idleTimeout: 60,
}
