import React, { useEffect, useState } from 'react'
import { articles } from './frontierArticles'
import './FrontierMedicinePage.css'

const topics = ['乙肝治疗', '降尿酸药物']
const categories = ['全部', ...topics, ...new Set(articles.map(article => article.category))]

export default function FrontierMedicinePage() {
  const [category, setCategory] = useState('全部')
  const [query, setQuery] = useState('')
  const [feed, setFeed] = useState({})
  const [unavailable, setUnavailable] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    fetch('/frontier-literature.json', { cache: 'no-store', signal: controller.signal })
      .then(response => {
        if (!response.ok) throw new Error()
        return response.json()
      })
      .then(setFeed)
      .catch(() => { if (!controller.signal.aborted) setUnavailable(true) })
    return () => controller.abort()
  }, [])
  const entries = new Map(articles.map(article => [article.url, article]))
  for (const topic of topics) {
    for (const item of feed[topic]?.items || []) {
      if (!entries.has(item.url)) entries.set(item.url, item)
    }
  }
  const keyword = query.trim().toLowerCase()
  const visible = [...entries.values()].filter(article =>
    (category === '全部' || category === article.category || category === article.topic) &&
    [article.title, article.summary, article.source, article.topic || ''].some(field => field.toLowerCase().includes(keyword))
  ).sort((a, b) => b.date.localeCompare(a.date))

  return <section className="frontier">
    <header className="page-header"><div>
      <h1 className="page-title">前沿医学</h1>
      <p className="page-subtitle">新药获批动态与临床研究 · 每日检索乙肝治疗和降尿酸药物文献</p>
    </div></header>
    <p className="frontier-count">{unavailable ? '文献索引暂不可用，当前显示精选资讯。' : topics.map(topic => {
      const checked = feed[topic]?.checkedAt
      return topic + ' · ' + (checked ? '最近检索 ' + new Date(checked).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : '等待检索记录')
    }).join('　｜　')}</p>
    <div className="frontier-tools">
      <div role="group" aria-label="资讯分类">
        {categories.map(item => <button type="button" key={item} aria-pressed={item === category}
          onClick={() => setCategory(item)}>{item}</button>)}
      </div>
      <input type="search" className="form-input" aria-label="搜索医学资讯" placeholder="搜索疾病、药物或研究"
        value={query} onChange={event => setQuery(event.target.value)} />
    </div>
    <p className="frontier-count" role="status">共 {visible.length} 条资讯</p>
    <div className="frontier-grid">
      {visible.map(article => <article className="card" key={article.url}>
        <header><span>{article.topic ? article.topic + ' · ' : ''}{article.category}</span><time dateTime={article.date}>{article.date}</time></header>
        <h2>{article.title}</h2>
        {article.summary && <p>{article.summary}</p>}
        <footer><small>{article.source}</small>
          <a href={article.url} target="_blank" rel="noopener noreferrer" aria-label={article.title + '，阅读原文（新窗口）'}>阅读原文 ↗</a>
        </footer>
      </article>)}
    </div>
    {!visible.length && <div className="card frontier-empty"><p>没有找到匹配的医学资讯</p>
      <button className="btn btn-secondary" onClick={() => { setQuery(''); setCategory('全部') }}>重置筛选</button>
    </div>}
  </section>
}
