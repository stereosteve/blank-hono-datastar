import { marked } from 'marked'

export function Markdown({ content }: { content: string }) {
  return (
    <div
      dangerouslySetInnerHTML={{ __html: marked.parse(content) as string }}
    />
  )
}
