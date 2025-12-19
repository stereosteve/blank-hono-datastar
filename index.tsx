import { Hono } from 'hono'
import type { FC } from 'hono/jsx'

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
      <button data-on:click="alert('I’m sorry, Dave. I’m afraid I can’t do that.')">
        Open the pod bay doors, HAL.
      </button>
    </Layout>
  )
}

app.get('/', (c) => {
  return c.html(<View />)
})

const port = process.env.PORT || '4121'

export default {
  port,
  fetch: app.fetch,
  idleTimeout: 60,
}
