function escapeLabel(text) {
  return text.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;")
}

function gallery(images,nodes) {
  const cards = images.map(node => {
    const title = escapeLabel(node.name || "Слой без названия · " + node.id)
    const parents = escapeLabel(node.breadcrumb.slice(0,-1).join(" / "))
    const preview = node.image ? '<a href="' + node.image + '"><img loading="lazy" src="' + node.image + '" alt="' + title + '"></a>' : '<p>PNG отсутствует</p>'
    const link = node.url ? '<a href="' + escapeLabel(node.url) + '">' + title + ' ↗</a>' : title
    const children = (node.kind === 'block' ? nodes : []).filter(child => child.blockId === node.id && child.url)
      .map(child => '<li><a href="' + escapeLabel(child.url) + '">' + escapeLabel(child.name) + '</a></li>')
    const links = children.length ? '<details><summary>Вложенные слои · ' + children.length + '</summary><ul>' + children.join("") + '</ul></details>' : ""
    return '<article><small>' + parents + '</small><h2>' + link + '</h2>' + preview + links + '</article>'
  })
  return '<!doctype html><html lang="ru"><meta charset="utf-8"><title>Figma</title><style>body{background:#edf1f6;color:#203449;font:16px system-ui;margin:32px;display:grid;grid-template-columns:repeat(auto-fit,minmax(295px,1fr));gap:20px}article{background:white;border-radius:12px;padding:18px;overflow-wrap:anywhere}a{color:#086859}h2{font-size:17px}img{width:100%;height:440px;object-fit:contain}</style><a style="grid-column:1/-1" href="screens.html">Ссылки на экраны и блоки →</a>' + cards.join("\n") + '</html>'
}

function screenIndex(nodes) {
  const path = []
  const rows = []
  const link = node => {
    const name = escapeLabel(node.name || "Слой без названия · " + node.id)
    return node.url ? '<a href="' + escapeLabel(node.url) + '">' + name + '</a>' : name
  }
  for (const node of nodes) {
    path.length = node.level
    path.push(node)
    if (node.kind !== "screen") continue
    const section = path.slice(0,-1).map(link).join(" / ")
    const image = node.image
    const overview = image ? '<a href="' + escapeLabel(image) + '">' + "PNG" + '</a>' : '—'
    rows.push('<tr><td>' + section + '</td><td>' + link(node) + '</td><td>' +
      escapeLabel(node.id) + '</td><td>' + overview + '</td></tr>')
  }
  return `<!doctype html><html lang="ru"><meta charset="utf-8"><title>Экраны Figma</title>
<style>body{font:15px system-ui;margin:32px;color:#19283b}table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:10px;border-bottom:1px solid #dfe7ef}th{position:sticky;top:0;background:#eaf1f7}a{color:#086859}tr:hover{background:#f1faf6}</style>
<h1>Экраны Figma · ` + rows.length + `</h1><p>Откройте экран или блок в Figma по названию. Для поиска используйте Ctrl+F.</p>
<table><thead><tr><th>Блоки в Figma</th><th>Экран в Figma</th><th>ID экрана</th><th>Файл экрана</th></tr></thead><tbody>` + rows.join("") + "</tbody></table></html>"
}
