import { Hono } from 'hono'
import type { FC } from 'hono/jsx'
import { ServerSentEventGenerator } from '@starfederation/datastar-sdk/web'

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

        <link
          href="https://cdn.jsdelivr.net/npm/beercss@3.13.1/dist/cdn/beer.min.css"
          rel="stylesheet"
        />
        <script
          type="module"
          src="https://cdn.jsdelivr.net/npm/beercss@3.13.1/dist/cdn/beer.min.js"
        ></script>
        <script
          type="module"
          src="https://cdn.jsdelivr.net/npm/material-dynamic-colors@1.1.2/dist/cdn/material-dynamic-colors.min.js"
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
      <div id="hal">todo</div>
      <button data-on:click="@get('/live')">
        Open the pod bay doors, HAL.
      </button>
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

const port = process.env.PORT || '4121'

export default {
  port,
  fetch: app.fetch,
  idleTimeout: 60,
}
