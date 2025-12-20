import { Hono } from 'hono'
import type { FC } from 'hono/jsx'
import { ServerSentEventGenerator } from '@starfederation/datastar-sdk/web'
import { Storage } from '@google-cloud/storage'
import { sanitizeGcpBucketName } from './util/sanitizeGcpBucketName'

const GCP_BUCKET_PREFIX = process.env.GCP_BUCKET_PREFIX || ''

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
      <body>
        <main class="responsive">{props.children}</main>
      </body>
    </html>
  )
}

const View = (props: { buckets: Array<{ name: string }> }) => {
  return (
    <Layout title="home">
      <h2>Buckets ({props.buckets.length})</h2>
      {props.buckets.length === 0 ? (
        <p>No buckets found</p>
      ) : (
        <ul>
          {props.buckets.map((bucket) => (
            <li key={bucket.name}>
              <a href={`/${bucket.name}`}>{bucket.name}</a>
            </li>
          ))}
        </ul>
      )}

      <dialog id="add_bucket" class="small-round small-elevate">
        <h5>Add Bucket</h5>
        <form
          action="/create-bucket"
          method="post"
          enctype="multipart/form-data"
        >
          <div class="">
            <div class="max field border">
              <input
                autocomplete={'off'}
                type="text"
                name="bucketName"
                placeholder="Enter bucket name"
                required
              />
            </div>
            <nav class="right-align no-space">
              <button class="small-round" type="submit">
                Create Bucket
              </button>
            </nav>
          </div>
        </form>
      </dialog>

      <nav class="no-space">
        <button data-ui="#add_bucket" class="small-round">
          Add bucket
        </button>
      </nav>
    </Layout>
  )
}

app.get('/', async (c) => {
  try {
    const storage = new Storage()
    const [buckets] = await storage.getBuckets()

    return c.html(
      <View buckets={buckets.map((b) => ({ name: b.name || '' }))} />
    )
  } catch (error) {
    return c.html(<View buckets={[]} />)
  }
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

app.post('/create-bucket', async (c) => {
  try {
    const formData = await c.req.formData()
    const bucketName = sanitizeGcpBucketName(
      `${GCP_BUCKET_PREFIX}${formData.get('bucketName')}`
    )

    if (!bucketName) {
      return c.html(
        <div id="bucket-result" style="color: red;">
          Bucket name is required
        </div>
      )
    }

    const storage = new Storage()

    const [exists] = await storage.bucket(bucketName).exists()
    if (exists) {
      return c.redirect(`/${bucketName}`)
    }

    const [bucket] = await storage.createBucket(bucketName)

    return c.redirect(`/${bucket.name}`)
  } catch (error) {
    return c.html(
      <div id="bucket-result" style="color: red;">
        Error creating bucket:{' '}
        {error instanceof Error ? error.message : String(error)}
      </div>
    )
  }
})

app.get('/:bucketName/download/:fileName', async (c) => {
  const bucketName = c.req.param('bucketName')
  const fileName = decodeURIComponent(c.req.param('fileName'))

  try {
    const storage = new Storage()
    const bucket = storage.bucket(bucketName)
    const file = bucket.file(fileName)

    const [fileBuffer] = await file.download()
    const [metadata] = await file.getMetadata()

    return new Response(fileBuffer, {
      headers: {
        'Content-Type': metadata.contentType || 'application/octet-stream',
        'Content-Disposition': `attachment; filename="${fileName}"`,
        'Content-Length': metadata.size?.toString() || '0',
      },
    })
  } catch (error) {
    return c.html(
      <Layout title="Error">
        <h1>Download Error</h1>
        <p style="color: red;">
          {error instanceof Error ? error.message : String(error)}
        </p>
        <a href={`/${bucketName}`}>← Back to bucket</a>
      </Layout>
    )
  }
})

app.get('/:bucketName', async (c) => {
  const bucketName = c.req.param('bucketName')

  try {
    const storage = new Storage()
    const bucket = storage.bucket(bucketName)

    const [files] = await bucket.getFiles()

    return c.html(
      <Layout title={`Bucket: ${bucketName}`}>
        <a href="/">← Back to home</a>
        <h1>{bucketName}</h1>

        <hr />

        <h5>Files ({files.length})</h5>
        {files.length === 0 ? (
          <p>No files in this bucket</p>
        ) : (
          <table class="border">
            <thead>
              <tr>
                <th>Name</th>
                <th>Size</th>
                <th>Type</th>
                <th>Updated</th>
              </tr>
            </thead>
            <tbody>
              {files.map((file) => (
                <tr key={file.name}>
                  <td>
                    <a
                      href={`/${bucketName}/download/${encodeURIComponent(
                        file.name
                      )}`}
                    >
                      {file.name}
                    </a>
                  </td>
                  <td>{Math.round(+(file.metadata.size || 0) / 1024)} KB</td>
                  <td>{file.metadata.contentType || 'unknown'}</td>
                  <td>
                    {file.metadata.updated
                      ? new Date(file.metadata.updated).toLocaleString()
                      : '-'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        <dialog id="add_file" class="small-round">
          <h5>Add File</h5>
          <form
            action={`/${bucketName}/upload`}
            method="post"
            enctype="multipart/form-data"
          >
            <div class="field border">
              <input type="file" name="file" required />
              <input type="text" />
            </div>
            <nav class="right-align no-space">
              <button class="small-round" type="submit">
                Upload
              </button>
            </nav>
          </form>
        </dialog>

        <nav class="no-space">
          <button class="small-round" data-ui="#add_file">
            Add file
          </button>
        </nav>
      </Layout>
    )
  } catch (error) {
    return c.html(
      <Layout title="Error">
        <h1>Error</h1>
        <p style="color: red;">
          {error instanceof Error ? error.message : String(error)}
        </p>
        <a href="/">← Back to home</a>
      </Layout>
    )
  }
})

app.post('/:bucketName/upload', async (c) => {
  const bucketName = c.req.param('bucketName')

  try {
    const formData = await c.req.formData()
    const file = formData.get('file') as File

    if (!file) {
      throw new Error('No file provided')
    }

    const storage = new Storage()
    const bucket = storage.bucket(bucketName)
    const blob = bucket.file(file.name)

    const buffer = await file.arrayBuffer()
    await blob.save(Buffer.from(buffer), {
      metadata: {
        contentType: file.type,
      },
    })

    return c.redirect(`/${bucketName}`)
  } catch (error) {
    return c.html(
      <Layout title="Error">
        <h1>Upload Error</h1>
        <p style="color: red;">
          {error instanceof Error ? error.message : String(error)}
        </p>
        <a href={`/${bucketName}`}>← Back to bucket</a>
      </Layout>
    )
  }
})

const port = process.env.PORT || '4121'

export default {
  port,
  fetch: app.fetch,
  idleTimeout: 60,
}
