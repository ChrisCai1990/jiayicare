import React, { useState } from 'react'
import { articles } from './frontierArticles'
import './FrontierMedicinePage.css'

const categories = ['全部', ...new Set(articles.map(article => article.category))]

export default function FrontierMedicinePage() {
  const [category, setCategory] = useState('全部')
  const [query, setQuery] = useState('')
  const keyword = query.trim().toLowerCase()
  const visible = articles.filter(article =>
    (category === '全部' || category === article.category) &&
    [article.title, article.summary, article.source].some(field => field.toLowerCase().includes(keyword))
  ).sort((a, b) => b.date.localeCompare(a.date))

  return <section className="frontier">
    <header className="page-header"><div>
      <h1 className="page-title">前沿医学</h1>
      <p className="page-subtitle">新药审批动态与治疗研究精选</p>
    </div></header>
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
        <header><span>{article.category}</span><time dateTime={article.date}>{article.date}</time></header>
        <h2>{article.title}</h2>
        <p>{article.summary}</p>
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
