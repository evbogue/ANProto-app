import { useMemo, useState } from 'react'
import Markdown, { defaultUrlTransform } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { common, createLowlight } from 'lowlight'
import { Button } from '@/components/ui/button'
import './repository-preview.css'

const highlighter = createLowlight(common)
const aliases = { mjs: 'javascript', cjs: 'javascript', jsx: 'javascript', tsx: 'typescript', sh: 'bash', html: 'xml', svg: 'xml', py: 'python', rs: 'rust', h: 'c', yml: 'yaml' }

function tokens(nodes) {
  return nodes.map((node, i) => node.type === 'text' ? node.value :
    <span key={i} className={node.properties.className?.join(' ')}>{tokens(node.children)}</span>)
}

function Code({ text, language }) {
  const content = useMemo(() => {
    const lang = aliases[language] || language
    if (!lang || !highlighter.registered(lang) || text.length > 100000) return text
    return tokens(highlighter.highlight(lang, text).children)
  }, [language, text])
  return <code>{content}</code>
}

export function RepositoryPreview({ text, path, repo, commit, pinned, entries }) {
  const [source, setSource] = useState(false)
  const markdown = /(?:^|\/)readme$|\.(md|markdown|mdown)$/i.test(path)
  function urlTransform(value, key) {
    if (!value || value.includes('\\') || Array.from(value).some(char => char.charCodeAt(0) < 32)) return ''
    if (/^[a-z][a-z\d+.-]*:|^\/\//i.test(value)) return defaultUrlTransform(value)
    const url = new URL(value, 'https://repository.invalid/' + path.split('/').map(encodeURIComponent).join('/'))
    let target
    try { target = decodeURIComponent(url.pathname.slice(1)).replace(/\/$/, '') } catch { return '' }
    if (key === 'src') return '/git/' + repo + '/raw/' + url.pathname.slice(1) + '?rev=' + encodeURIComponent(commit)
    const directory = url.pathname.endsWith('/') || entries.some(entry => entry.type === 'tree' && entry.name === target)
    return pinned(!target ? 'overview' : directory ? 'tree' : 'blob', target)
  }
  return <section className="repo-preview min-w-0">
    {markdown && <Button type="button" variant="outline" size="sm" aria-pressed={source} className="mb-2" onClick={() => setSource(!source)}>{source ? 'Show preview' : 'Show source'}</Button>}
    {markdown && !source ? <article className="repo-markdown">
      <Markdown remarkPlugins={[remarkGfm]} skipHtml urlTransform={urlTransform} components={{
        code: ({ children, className }) => <Code language={className?.replace(/^language-/, '')} text={String(children)} />,
      }}>{text}</Markdown>
    </article> : <pre tabIndex={0} aria-label={path}><Code language={path.split('.').pop().toLowerCase()} text={text} /></pre>}
  </section>
}
