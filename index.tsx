import { Hono } from 'hono'
import type { FC } from 'hono/jsx'
import { ServerSentEventGenerator } from '@starfederation/datastar-sdk/web'
import { streamText } from 'ai'
import { google } from '@ai-sdk/google'
import { marked } from 'marked'
import { filesRoutes } from './routes/files'
import { Markdown } from './components/Markdown'
import { agentRoutes } from './routes/agent'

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

app.route('', filesRoutes)
app.route('', agentRoutes)

const port = process.env.PORT || '4121'

export default {
  port,
  fetch: app.fetch,
  idleTimeout: 60,
}
