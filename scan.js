// Chrome injects this function alone into the tab's isolated world.
async function scanLayers(run, depth = "blocks") {
  if (globalThis.bpcScan) return {error: "В этой вкладке уже идёт обход."}
  if (!/^https:\/\/(www\.)?figma\.com\/(design|file)\//.test(location.href)) {
    return {error: "Откройте файл Figma Design."}
  }
  const base = location.origin + location.pathname
  const pages = () => [...document.querySelectorAll("[data-page-row-id]")]
  const pageId = el => el?.getAttribute("data-page-row-id")
  const current = () => pages().find(p => p.querySelector('[aria-current="page"]'))
  const original = pageId(current())
  const rows = () => [...document.querySelectorAll('[role="row"][data-fpl-tree-row-index]')]
  const index = row => row.hasAttribute("aria-rowindex")
    ? Number(row.getAttribute("aria-rowindex")) - 1
    : Number(row.dataset.fplTreeRowIndex)
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
  const issues = []
  const nodes = []
  let skippedHidden = 0
  const idOf = row => row.querySelector('[data-testid$="-layers-panel-row"]')?.dataset.testid.split("-layers-panel-row")[0]
  const link = id => {
    if (!/^I?\d+:\d+(;\d+:\d+)*$/.test(id)) return null
    const url = new URL(base)
    const value = id.replaceAll(":", "-")
    url.searchParams.set("node-id", value.split(";")[0].replace(/^I/, ""))
    if (value.includes(";")) url.searchParams.set("sublayer-id", value)
    return url.href
  }
  const extraLevels = depth === "all" ? Infinity : Number(depth) || 0
  const targets = pages()
    .map(p => ({id:pageId(p), name:p.textContent.trim()}))
  if (!original || !targets.length) return {error:"Раскройте Pages и Layers в левой панели Figma."}
  function check() {
    if (globalThis.bpcScan !== run) throw Error("Обход остановлен.")
    if (location.origin + location.pathname !== base) throw Error("Файл изменился.")
  }
  async function switchPage(id) {
    if (pageId(current()) === id) return
    const button = pages().find(p => pageId(p) === id)?.querySelector("button")
    if (!button) throw Error("Страница недоступна в Pages.")
    const before = idOf(rows()[0] || document)
    button.click()
    for (let attempt = 0; attempt < 50; attempt++) {
      await pause(80)
      if (pageId(current()) === id && idOf(rows()[0] || document) !== before) {
        await pause(160)
        return
      }
    }
    throw Error("Смена страницы не подтверждена.")
  }
  function scrollParent(row) {
    for (let el = row.parentElement; el && el !== document.body; el = el.parentElement) {
      if (/auto|scroll|overlay/.test(getComputedStyle(el).overflowY)) return el
    }
    return row.parentElement.parentElement
  }
  async function readPage(page) {
    const first = rows()[0]
    if (!first) throw Error("Слои недоступны или страница пуста.")
    const panel = scrollParent(first)
    const previous = panel.scrollTop
    const stack = [page.id]
    const seen = new Set()
    const opened = new Map()
    const caret = '[data-testid="layers-panel-expand-caret"]'
    let next = 0
    let stalls = 0
    let skippedDepth = Infinity
    let screenLevel = Infinity
    const list = first.parentElement
    let cursor = 0
    try {
      panel.scrollTop = 0
      await pause(120)
      while (true) {
        check()
        if (pageId(current()) !== page.id) throw Error("Активная страница изменилась.")
        // Figma counts 24px FIXED / SCROLLS headers in aria-rowindex.
        const batch = [...list.querySelectorAll('[role="row"][aria-rowindex], [role="row"][data-fpl-tree-row-index]')]
          .sort((a,b) => index(a) - index(b))
        let changed = false
        const start = next
        for (const row of batch) {
          if (index(row) !== next) continue
          const height = parseFloat(row.style.height) || row.offsetHeight || 32
          if (!row.hasAttribute("data-fpl-tree-row-index") && !idOf(row) && height < 30) {
            cursor += height
            next++
            continue
          }
          const level = Number(row.getAttribute("aria-level"))
          const type = row.querySelector('[role="img"][aria-label]')?.getAttribute("aria-label") || "Layer"
          const id = idOf(row)
          if (level <= skippedDepth) skippedDepth = Infinity
          if (level > skippedDepth) {
            cursor += height
            next++
            continue
          }
          if (!id || !row.hasAttribute("aria-level") || !stack[level]) {
            throw Error("Не удалось определить ID или родителя строки " + (next+1))
          }
          // In the read-only Layers tree Figma dims hidden rows with this
          // inline token. Their children can still be present when expanded.
          if (row.style.color === "var(--color-text-disabled)" ||
              row.getAttribute("data-visible") === "false") {
            skippedHidden++
            skippedDepth = level
            cursor += height
            next++
            continue
          }
          // Measure depth from each screen so nested sections stay reachable.
          if (level <= screenLevel) {
            screenLevel = /^(section|group|секция|группа)$/i.test(type) ? Infinity : level
          }
          const expand = level < screenLevel + extraLevels
          if (expand && row.getAttribute("aria-expanded") === "false") {
            const button = row.querySelector(caret)
            if (button && !opened.has(id)) {
              opened.set(id, cursor)
              button.click()
              for (let wait = 0; wait < 15; wait++) {
                await pause(40)
                if (!row.isConnected || row.getAttribute("aria-expanded") === "true") break
              }
              changed = true
              break // Child rows change all subsequent virtual indices.
            }
            issues.push(page.name + " / " + id + " — не удалось раскрыть")
          }
          if (!expand) skippedDepth = level
          if (seen.has(id)) throw Error("Порядок слоёв изменился. Повторите сканирование.")
          seen.add(id)
          const name = row.querySelector('[data-testid$="-layers-panel-row"]').textContent.trim()
          const url = link(id)
          if (!url) issues.push(page.name + " — не удалось построить ссылку для " + (name || id))
          const position = Number(row.getAttribute("aria-posinset")) || undefined
          nodes.push({id, name, type, url, parentId:stack[level], level:level+1, position})
          stack.length = level+1
          stack.push(id)
          cursor += height
          next++
        }
        await chrome.runtime.sendMessage({run, page:page.name, count:nodes.length})
        if (changed) continue
        if (next === start) stalls++
        else stalls = 0
        if (stalls > 5) throw Error("Пробел в списке Layers около строки " + (next+1))
        const bottom = panel.scrollTop + panel.clientHeight >= panel.scrollHeight - 1
        if (bottom && batch.length && next > index(batch.at(-1)) && cursor >= list.offsetHeight - 1) break
        panel.scrollTop = Math.max(0, cursor - Math.min(64, panel.clientHeight/3))
        await pause(100)
      }
    } finally {
      // Closing in reverse order preserves the indices of earlier rows.
      for (const [id, position] of [...opened].reverse()) {
        if (globalThis.bpcScan !== run) break
        if (pageId(current()) !== page.id || location.origin + location.pathname !== base) break
        let row = rows().find(r => idOf(r) === id)
        if (!row) {
          panel.scrollTop = position
          await pause(80)
          row = rows().find(r => idOf(r) === id)
        }
        if (row?.getAttribute("aria-expanded") === "true") row.querySelector(caret)?.click()
      }
      panel.scrollTop = previous
    }
  }
  globalThis.bpcScan = run
  try {
    for (const page of targets) {
      check()
      nodes.push({...page, type:"Page", level:0, parentId:null, url:link(page.id)})
      try {
        await switchPage(page.id)
        check()
        await readPage(page)
      } catch (error) {
        issues.push(page.name + " — " + error.message)
      }
    }
    check()
    return {base, activePageId:original, title:document.title.replace(/\s+[–-] Figma$/, ""), scope:"all", depth, nodes, issues,
      scannedAt:new Date().toISOString(), skippedHidden, coverage:"Pages and visible Layers DOM only"}
  } catch (error) {
    return {error:error.message}
  } finally {
    if (location.origin + location.pathname === base) {
      try { await switchPage(original) } catch { issues.push("Верните исходную страницу вручную.") }
    }
    delete globalThis.bpcScan
  }
}
