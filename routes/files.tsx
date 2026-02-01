import { join, dirname, basename } from 'path'
import { readdir, stat } from 'fs/promises'
import { Layout } from './layout'
import { Hono } from 'hono'
import type { FC } from 'hono/jsx'

const app = new Hono()
const BASE_DIR = process.cwd()

async function getDirectoryContents(dirPath: string) {
  const entries = await readdir(dirPath, { withFileTypes: true })
  return entries
    .filter((e) => !e.name.startsWith('.'))
    .map((e) => ({
      name: e.name,
      isDirectory: e.isDirectory(),
    }))
    .sort((a, b) => {
      if (a.isDirectory && !b.isDirectory) return -1
      if (!a.isDirectory && b.isDirectory) return 1
      return a.name.localeCompare(b.name)
    })
}

const FilesLayout: FC<{ currentPath: string }> = async (props) => {
  const fullPath = join(BASE_DIR, props.currentPath || '')
  const fileStat = await stat(fullPath).catch(() => null)
  const isDir = fileStat?.isDirectory() ?? true
  const dirPath = isDir ? fullPath : dirname(fullPath)
  const relativeDirPath = isDir ? props.currentPath : dirname(props.currentPath)

  const entries = await getDirectoryContents(dirPath)
  const parentPath =
    relativeDirPath && relativeDirPath !== '/' ? dirname(relativeDirPath) : null

  let fileContent = ''
  let selectedFile = ''
  if (!isDir && fileStat) {
    selectedFile = basename(fullPath)
    const file = Bun.file(fullPath)
    fileContent = await file.text()
  }

  return (
    <Layout title="Files">
      <div style="display: flex; height: 100vh;">
        <div
          id="sidebar"
          style="width: 250px; border-right: 1px solid #ccc; padding: 10px; overflow-y: auto;"
        >
          <h3 style="margin: 0 0 10px 0;">
            <a
              href="#"
              data-on:click__prevent="@get('/files/')"
              style="text-decoration: none; color: #333;"
            >
              📁 /
            </a>
            {relativeDirPath &&
              relativeDirPath.split('/').map((segment, i, arr) => {
                const segmentPath = arr.slice(0, i + 1).join('/')
                return (
                  <span>
                    <a
                      href="#"
                      data-on:click__prevent={`@get('/files/${segmentPath}')`}
                      style="text-decoration: none; color: #0066cc;"
                    >
                      {segment}
                    </a>
                    {i < arr.length - 1 && ' / '}
                  </span>
                )
              })}
          </h3>
          <ul style="list-style: none; padding: 0; margin: 0;">
            {entries.map((entry) => {
              const entryPath = relativeDirPath
                ? `${relativeDirPath}/${entry.name}`
                : entry.name
              return (
                <li style="padding: 4px 0;">
                  <a
                    href={`/files/${entryPath}`}
                    data-on:click__prevent={`
                      @get('/files/${entryPath}')
                      history.replaceState({}, '', '/files/${entryPath}');
                    `}
                    style={`text-decoration: none; color: ${selectedFile === entry.name ? '#0066cc; font-weight: bold' : '#333'};`}
                  >
                    {entry.isDirectory ? '📁' : '📄'} {entry.name}
                  </a>
                </li>
              )
            })}
          </ul>
        </div>
        <div id="content" style="flex: 1; padding: 20px; overflow: auto;">
          {fileContent ? (
            <div>
              <h2>{selectedFile}</h2>
              <pre style="background: #f5f5f5; padding: 15px; border-radius: 4px; overflow-x: auto;">
                <code>{fileContent}</code>
              </pre>
            </div>
          ) : (
            <div style="color: #666;">Select a file to view its contents</div>
          )}
        </div>
      </div>
    </Layout>
  )
}

app.get('/files/*', async (c) => {
  const path = c.req.path.replace(/\/files\/?/, '') || ''
  return c.html(<FilesLayout currentPath={path} />)
})

app.get('/files', (c) => {
  return c.redirect('/files/')
})

export const filesRoutes = app
