// Run in Chrome's isolated world.
async function selectRange(base, pageId, ids, ancestors, token) {
  const wait = async ms => {
    await new Promise(resolve => setTimeout(resolve, ms))
    if (token && globalThis.bpcStoppedExport === token) throw Error("Экспорт остановлен.")
  }
  const marker = '[data-testid$="-layers-panel-row"]'
  const id = row => row.querySelector(marker)?.dataset.testid.split("-layers-panel-row")[0]
  const current = () => document.querySelector('[data-page-row-id] [aria-current="page"]')?.closest("[data-page-row-id]")?.dataset.pageRowId
  const rows = () => [...document.querySelectorAll('[data-fpl-tree-row-index]')]
    .sort((a,b) => a.dataset.fplTreeRowIndex - b.dataset.fplTreeRowIndex)
  const matches = () => location.origin + location.pathname === base && current() === pageId
  if (!matches()) return "Вернитесь на исходную страницу Figma или повторите сканирование."
  if (!ids.length) return "Выберите верхние слои рабочей страницы."
  const describe = () => selected().map(id).filter(Boolean).slice(0,8).join(", ") || "нет"
  const expectedLevel = ancestors.length
  const selected = () => [...document.querySelectorAll('[data-fpl-tree-row-index][aria-selected="true"]')]
  function verified() {
    const active = selected()
    return active.length === ids.length && active.every(row => ids.includes(id(row)))
  }
  if (verified() && selected().every(row => row.getAttribute("aria-expanded") !== "true")) return ""
  const first = rows()[0]
  if (!first) return "Откройте панель Layers."
  let panel = first.parentElement
  while (panel && !/auto|scroll|overlay/.test(getComputedStyle(panel).overflowY)) panel = panel.parentElement
  panel ||= first.parentElement.parentElement

  async function findRow(key) {
    const visible = () => rows().find(row => id(row) === key)
    const here = visible()
    if (here) return here
    panel.scrollTop = 0
    for (let pass=0; pass<500; pass++) {
      await wait(70)
      if (!matches()) return
      const row = visible()
      if (row) return row
      if (panel.scrollTop + panel.clientHeight >= panel.scrollHeight-1) return
      panel.scrollTop += Math.max(32,panel.clientHeight-32)
    }
  }
  async function setExpanded(row, expanded) {
    const key = id(row)
    const desired = String(expanded)
    if (!row.hasAttribute("aria-expanded") || row.getAttribute("aria-expanded") === desired) return true
    const caret = row.querySelector('[data-testid="layers-panel-expand-caret"]')
    if (!caret || !matches()) return false
    caret.click()
    for (let attempt=0; attempt<24; attempt++) {
      await wait(50)
      const live = rows().find(r => id(r) === key)
      if (live?.getAttribute("aria-expanded") === desired) return true
    }
    return false
  }
  // Neighbouring screen batches usually share the same viewport. A rendered
  // descendant proves its ancestors are already expanded, even off-screen.
  function firstNeededAncestor() {
    const rendered = new Set(rows().map(id))
    if (rendered.has(ids[0])) return ancestors.length
    for (let i=ancestors.length-1; i>=0; i--) {
      if (rendered.has(ancestors[i])) return i
    }
    return 0
  }
  let startAt = firstNeededAncestor()
  if (startAt === 0 && ancestors.length > 1 && panel.scrollTop + panel.clientHeight < panel.scrollHeight-1) {
    // At a virtual-list boundary, try the next viewport once before a full search.
    panel.scrollTop += Math.max(32,panel.clientHeight-32)
    await wait(70)
    startAt = firstNeededAncestor()
  }
  for (const key of ancestors.slice(startAt)) {
    const row = await findRow(key)
    if (!row || !await setExpanded(row,true)) return "Не удалось раскрыть родителя " + key
  }
  // Collapse expanded targets before selection. Their children can occupy
  // thousands of virtual rows and inherit the parent's aria-selected flag.
  for (const key of ids) {
    const row = await findRow(key)
    if (!row) return "В Layers не найдена строка " + key
    if (Number(row.getAttribute("aria-level")) !== expectedLevel) return "Изменился уровень " + key
    if (!await setExpanded(row,false)) return "Не удалось свернуть содержимое " + key
  }
  const head = await findRow(ids[0])
  if (!head) return "Не виден первый слой " + ids[0]
  const offset = head.getBoundingClientRect().top - panel.getBoundingClientRect().top
  if (offset < 0 || offset + ids.length*32 > panel.clientHeight) {
    panel.scrollTop += offset
    await wait(150)
  }
  const roots = rows()
  const start = roots.findIndex(row => id(row) === ids[0])
  if (start < 0 || !ids.every((key,i) => roots[start+i] && id(roots[start+i]) === key)) {
    return "Не все строки диапазона видны одновременно"
  }
  function click(key, shiftKey) {
    const row = rows().find(r => id(r) === key)
    if (!matches() || !row) return
    const target = row.querySelector(marker).querySelector('[role="gridcell"]') || row.querySelector(marker)
    const rect = target.getBoundingClientRect()
    const options = {bubbles:true, cancelable:true, view:window, shiftKey,
      clientX:rect.left+6, clientY:rect.top+8, pointerType:"mouse", isPrimary:true, pointerId:1}
    for (const type of ["pointerdown","mousedown","pointerup","mouseup","click"]) {
      const EventType = type.startsWith("pointer") ? PointerEvent : MouseEvent
      target.dispatchEvent(new EventType(type,{...options, buttons:type.endsWith("down") ? 1 : 0}))
    }
  }
  async function waitFor(test) {
    for (let attempt=0; attempt<16; attempt++) {
      await wait(60)
      if (matches() && test()) return true
    }
    return false
  }
  const firstOnly = () => selected().length === 1 && id(selected()[0]) === ids[0]
  if (!firstOnly()) {
    click(ids[0],false)
    if (!await waitFor(firstOnly)) {
      return "Первый слой " + ids[0] + " не выбран. Выделены " + describe()
    }
  }
  if (ids.length > 1) click(ids.at(-1),true)
  return await waitFor(verified) ? "" : "Ожидалось " + ids.join(", ") + ". Выделены " + describe()
}

const imageType = name => name.match(/\.(png|jpe?g|svg|webp)$/i)?.[1].toLowerCase()

// Read only image entries from the central directory of a Figma ZIP.
// Never use archive paths as output filenames.
async function unpackImages(file) {
  if (imageType(file.name)) return [{name:file.name,blob:file}]
  const bytes = await file.arrayBuffer()
  const view = new DataView(bytes)
  const u32 = at => view.getUint32(at,true)
  const u16 = at => view.getUint16(at,true)
  let end = bytes.byteLength - 22
  while (end >= 0 && end >= bytes.byteLength-65557 && u32(end) !== 0x06054b50) end--
  if (end < 0 || u32(end) !== 0x06054b50) throw Error("Выберите ZIP из Figma или отдельные изображения.")
  let offset = u32(end+16)
  const images = []
  for (let i=0; i<u16(end+10); i++) {
    if (u32(offset) !== 0x02014b50) throw Error("Повреждён каталог ZIP.")
    const compression = u16(offset+10)
    const size = u32(offset+20)
    const unpacked = u32(offset+24)
    const local = u32(offset+42)
    const length = u16(offset+28)
    const name = new TextDecoder().decode(bytes.slice(offset+46,offset+46+length))
    offset += 46+length+u16(offset+30)+u16(offset+32)
    if (!imageType(name) || name.startsWith("__MACOSX/")) continue
    if (u32(local) !== 0x04034b50 || ![0,8].includes(compression)) throw Error("Распакуйте ZIP и выберите файлы изображений.")
    const at = local+30+u16(local+26)+u16(local+28)
    let blob = file.slice(at,at+size)
    if (compression === 8) {
      const stream = blob.stream().pipeThrough(new DecompressionStream("deflate-raw"))
      blob = await new Response(stream).blob()
    }
    if (!blob.size || blob.size !== unpacked) throw Error("Повреждено изображение " + name)
    images.push({name,blob})
  }
  return images
}

function bindImages(roots, files) {
  // Figma turns "Section / Screen" into subdirectories in the ZIP.
  const key = name => name.normalize("NFC").trim().replace(/\s*\/\s*/g,"/")
    .replace(/\s+/g," ").replace(/[:*?"<>|\\]/g,"_").toLowerCase()
  const matched = new Map()
  const issues = []
  for (const file of files) {
    const stem = file.name.replace(/\.[^.]+$/, "")
    const aliases = [key(stem),key(stem.replace(/@[\d.]+x$/i,""))]
    let candidates = roots.filter(node => aliases.includes(key(node.name)))
    if (!candidates.length) {
      candidates = roots.filter(node => aliases.some(path => path.endsWith("/" + key(node.name))))
    }
    if (candidates.length !== 1) {
      issues.push("Проверьте соответствие имени слоя и файла " + file.name)
      continue
    }
    const id = candidates[0].id
    if (matched.has(id)) {
      issues.push("Несколько файлов для " + candidates[0].name)
      matched.set(id,null)
    } else matched.set(id,file)
  }
  return {matched,issues}
}
