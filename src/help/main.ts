import { Marked } from 'marked'
// マニュアル本体は docs/manual.md を唯一の原本とし、ビルド時に取り込む（実行時の fetch は不要）
import manual from '../../docs/manual.md?raw'
import './help.css'

const marked = new Marked({ gfm: true })

const slug = (text: string) => text.trim().replace(/\s+/g, '-')

const html = marked.parse(manual, { async: false }) as string
const content = document.getElementById('content')!
content.innerHTML = html

// 見出しに id を付け、h2 だけ目次にする
const toc = document.getElementById('toc')!
const title = document.createElement('div')
title.className = 'help-toc-title'
title.textContent = '目次'
toc.appendChild(title)

content.querySelectorAll('h2, h3').forEach(h => {
  const id = slug(h.textContent ?? '')
  h.id = id
  if (h.tagName === 'H2') {
    const a = document.createElement('a')
    a.href = `#${encodeURIComponent(id)}`
    a.textContent = h.textContent
    toc.appendChild(a)
  }
})

// 外部リンクは別タブで開く
content.querySelectorAll<HTMLAnchorElement>('a[href^="http"]').forEach(a => {
  a.target = '_blank'
  a.rel = 'noopener noreferrer'
})

const h1 = content.querySelector('h1')
if (h1?.textContent) document.title = `${h1.textContent} - sqlitegns`

if (location.hash) document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView()
