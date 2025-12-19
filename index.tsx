import { Hono } from 'hono'

const app = new Hono()

const View = () => {
  return (
    <html>
      <body>
        <h1>Hello Hono!</h1>
      </body>
    </html>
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
