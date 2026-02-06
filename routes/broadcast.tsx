import { Hono } from 'hono'
import { ServerSentEventGenerator } from '@starfederation/datastar-sdk/web'
import { Layout } from './layout'
import { Markdown } from '../components/Markdown'
import { EventEmitter } from 'events'

const app = new Hono()

// Global state for the broadcast
const emitter = new EventEmitter()
emitter.setMaxListeners(1000)

let currentContent = ''
let isRunning = false

async function startBroadcast() {
  if (isRunning) return
  isRunning = true

  const file = Bun.file('roman_empire.md')
  const text = await file.text()
  const words = text.split(/(\s+)/)

  while (true) {
    currentContent = ''
    for (const word of words) {
      currentContent += word
      emitter.emit('update', currentContent)
      const delay = Math.random() * 80 + 20 // 20-100ms random delay
      await Bun.sleep(delay)
    }
    // Loop back to start
  }
}

// Start the broadcast immediately
startBroadcast()

const View = () => {
  return (
    <Layout title="Broadcast">
      <h1>Broadcast</h1>

      <div id="content" style="max-height: 400px; overflow-y: auto;">
        Connecting...
      </div>

      <div data-init="@get('/broadcast/stream')" />
    </Layout>
  )
}

app.get('/broadcast', (c) => {
  return c.html(<View />)
})

app.get('/broadcast/stream', async (c) => {
  let handler = (c: string) => {}

  return ServerSentEventGenerator.stream(
    async (stream) => {
      // Listen for updates
      handler = (content: string) => {
        const el = (
          <div id="content">
            <hr />
            <Markdown content={content} />
            <hr />
          </div>
        )
        stream.patchElements(el.toString())
      }

      emitter.on('update', handler)
      if (currentContent) {
        handler(currentContent)
      }
    },
    {
      keepalive: true,
      onAbort() {
        emitter.off('update', handler)
      },
    }
  )
})

export const broadcastRoutes = app
