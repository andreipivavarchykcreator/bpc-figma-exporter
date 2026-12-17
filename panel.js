const get = id => document.getElementById(id)
const tabId = Number(location.hash.slice(1))
const statusText = text => get("status").textContent = text
let data
let run
let folder
let activeExport
function notify(text, warning = false) {
  const notice = get("notice")
  notice.className = warning ? "warn" : ""
  notice.textContent = text
  notice.hidden = false
  document.title = text.split("\n")[0]
}
let checks = []
const selected = () => data.nodes.filter((_, i) => checks[i].checked)

function update() {
  const chosen = selected()
  const count = chosen.length
  const {images,pageIds,groups} = planTree(chosen.map(node => ({...node})),data.nodes,get("overviews").checked)
  get("all").checked = count === checks.length
  get("all").indeterminate = count > 0 && count < checks.length
  get("count").textContent = "Страниц с PNG " + pageIds.length + " · картинок " + images.length
  get("overviewCount").textContent = groups.length ? "(" + groups.length + " PNG, медленнее)" : ""
  get("save").disabled = !images.length
  get("batch").hidden = true
  get("notice").hidden = true
}

function render() {
  const tree = get("tree")
  tree.replaceChildren()
  const parents = new Map()
  checks = data.nodes.map((node, i) => {
    const row = document.createElement("div")
    row.className = "row"
    row.style.paddingLeft = node.level * 16 + "px"
    const box = document.createElement("input")
    box.type = "checkbox"
    box.checked = true
    box.setAttribute("aria-label", node.name || "Untitled · " + node.id)
    parents.set(node.id, i)
    box.onchange = () => {
      for (let j=i+1; j<checks.length && data.nodes[j].level > node.level; j++) {
        checks[j].checked = box.checked
      }
      if (box.checked) {
        let parent = node.parentId
        while (parents.has(parent)) {
          const index = parents.get(parent)
          checks[index].checked = true
          parent = data.nodes[index].parentId
        }
      }
      update()
    }
    const label = document.createElement(node.url ? "a" : "span")
    label.textContent = node.name || "Untitled · " + node.id
    if (node.url) {
      label.href = node.url
      label.target = "_blank"
      label.rel = "noopener noreferrer"
    }
    const type = document.createElement("small")
    type.textContent = node.type
    row.append(box, label, type)
    tree.append(row)
    return box
  })
  get("results").hidden = false
  update()
}

get("overviews").onchange = update
get("all").onchange = () => {
  for (const box of checks) box.checked = get("all").checked
  update()
}
chrome.runtime.onMessage.addListener((message, sender) => {
  if (run && sender.tab?.id === tabId && message.run === run) {
    statusText(message.page + " · найдено " + message.count)
  }
})

get("attach").onclick = () => get("files").click()
get("files").onchange = async event => {
  const files = [...event.target.files]
  event.target.value = ""
  if (files.length) await saveBundle(files)
}
function reset() {
  data = null
  get("batch").hidden = true
  get("notice").hidden = true
  document.title = "BPC Figma Exporter"
  get("results").hidden = true
  get("save").disabled = true
  statusText("Нажмите «Сканировать».")
}
get("depth").onchange = reset

function stopScan() {
  return chrome.scripting.executeScript({
    target:{tabId}, args:[run],
    func: token => { if (globalThis.bpcScan === token) globalThis.bpcScan = "stop" }
  })
}
window.addEventListener("pagehide", () => {
  if (run) stopScan()
  if (activeExport) requestStop()
})
get("scan").onclick = async () => {
  if (run) {
    await stopScan()
    statusText("Возвращаю панели в исходное состояние…")
    return
  }
  reset()
  get("depth").disabled = true
  run = crypto.randomUUID()
  get("scan").textContent = "Остановить"
  statusText("Читаю страницы…")
  try {
    const [frame] = await chrome.scripting.executeScript({
      target:{tabId}, func:scanLayers, args:[run,get("depth").value]
    })
    if (!frame.result || frame.result.error) throw Error(frame.result?.error || "Вкладка недоступна.")
    data = frame.result
    render()
    const pages = data.nodes.filter(n => n.level === 0).length
    statusText(data.title + " · страниц " + pages + " · видимых слоёв " + (checks.length-pages) +
      (data.skippedHidden ? " · скрытых пропущено " + data.skippedHidden : "") +
      (data.issues.length ? " · замечаний " + data.issues.length + ". " + data.issues[0] : ". Сохраню картинки со всех отмеченных страниц."))
  } catch (error) {
    statusText(error.message)
  } finally {
    run = null
    get("depth").disabled = false
    get("scan").textContent = "Сканировать"
  }
}

async function write(dir, filename, content) {
  const file = await dir.getFileHandle(filename, {create:true})
  const stream = await file.createWritable()
  try {
    await stream.write(content)
    await stream.close()
  } catch (error) {
    await stream.abort().catch(() => {})
    throw error
  }
}
function markdown(nodes) {
  return nodes.map(node => {
    const name = (node.name || node.id).replace(/[\r\n]/g," ").replace(/[\\*_[\]<>~\x60]/g,"\\$&")
    const label = node.url ? "[" + name + "](" + node.url + ")" : name
    return "  ".repeat(node.level) + "- " + label + (node.image ? " · [Изображение](" + node.image + ")" : node.blockImage ? " · [Блок](" + node.blockImage + ")" : "")
  }).join("\n") + "\n"
}
async function pickFolder() {
  try {
    folder = await window.showDirectoryPicker({mode:"readwrite"})
    const change = get("changeFolder")
    change.hidden = false
    change.textContent = "Сменить папку · " + folder.name
    return true
  } catch (error) {
    if (error.name !== "AbortError") notify(error.message,true)
    return false
  }
}
get("changeFolder").onclick = pickFolder
get("save").onclick = () => saveBundle()
get("resume").onclick = async () => {
  try {
    const dir = await window.showDirectoryPicker({mode:"readwrite"})
    await saveBundle(null,dir)
  } catch (error) {
    if (error.name !== "AbortError") notify(error.message,true)
  }
}
function requestStop() {
  if (!activeExport || activeExport.stopped) return
  activeExport.stopped = true
  get("stop").disabled = true
  get("stage").textContent = "Останавливаю выгрузку…"
  if (!activeExport.importing) stopExport(tabId,activeExport.token)
}
get("stop").onclick = requestStop
function startProgress(total) {
  const started = Date.now()
  const save = get("save")
  let written = 0
  function tick() {
    const seconds = Math.floor((Date.now() - started) / 1000)
    get("elapsed").textContent = Math.floor(seconds/60) + ":" + String(seconds%60).padStart(2,"0")
  }
  function renderCount() {
    // Reserve completion for the gallery, links and final report.
    const percent = Math.min(99,Math.floor(100 * written / Math.max(1,total)))
    get("meter").value = percent
    get("percent").textContent = percent + "%"
    get("written").textContent = "Картинок " + written + " из " + total
    document.title = percent + "% · Сохранение Figma"
  }
  renderCount()
  tick()
  const timer = setInterval(tick,1000)
  save.hidden = true
  get("stop").hidden = false
  get("stop").disabled = false
  get("saving").hidden = false
  return {
    saved(count = 1) { written += count; renderCount() },
    stage(text) { get("stage").textContent = get("stage").title = text },
    stop() {
      clearInterval(timer)
      get("saving").hidden = true
      get("stop").hidden = true
      get("stop").disabled = true
      save.hidden = false
    }
  }
}
async function saveBundle(importFiles, resumeDir) {
  if (activeExport) return
  if (!resumeDir && !folder && !await pickFolder()) return
  const {nodes, issues:scanIssues, ...meta} = data
  const issues = [...scanIssues]
  const failures = new Map()
  const chosen = selected().map(node => ({...node}))
  meta.includeOverviews = get("overviews").checked
  const plan = planTree(chosen,nodes,meta.includeOverviews)
  const {images,batches} = plan
  const report = {...meta, found:nodes.length, saved:chosen.length, issues}
  const name = resumeDir?.name || "Figma-" + new Date().toISOString().replace(/[:.]/g,"-") + "-" + crypto.randomUUID().slice(0,6)
  const controls = [...document.querySelectorAll("button,input,select")].filter(el => !el.disabled)
  controls.forEach(el => el.disabled = true)
  get("notice").hidden = true
  get("batch").hidden = true
  const job = activeExport = {token:crypto.randomUUID(), stopped:false, importing:!!importFiles}
  const meter = startProgress(images.length)
  statusText("Не закрывайте окно до завершения сохранения.")
  meter.stage(importFiles ? "Читаю изображения…" : "Готовлю папку…")
  try {
    const dir = resumeDir || await folder.getDirectoryHandle(name, {create:true})
    if (resumeDir) {
      meter.stage("Проверяю папку и ранее сохранённые PNG…")
      const reused = await resumeImages(dir,data,chosen,plan,job)
      if (job.stopped) {
        statusText("Проверка остановлена. Папка не изменена.")
        return
      }
      report.reusedImages = reused
      meter.saved(reused)
    }
    if (importFiles) {
      const input = []
      for (const file of importFiles) {
        if (job.stopped) break
        input.push(...await unpackImages(file))
      }
      if (!job.stopped) {
        meter.stage("Записываю изображения…")
        issues.push(...await saveBatch(dir,images.filter(n => n.level === 1),input,meter.saved,job))
      }
    } else {
      const usesUntitled = node => !node.name || /^untitled$/i.test(node.name.split("/").at(-1).trim())
      let unnamedTimeout = false
      async function exportPage(queue) {
        let failed = 0
        const retries = new Set()
        for (const [index,batch] of queue.entries()) {
          if (job.stopped) break
          // A late Untitled.png must not be assigned to a second blank layer.
          if (unnamedTimeout && batch.some(usesUntitled)) {
            const safe = batch.filter(node => !usesUntitled(node))
            for (const node of safe) queue.push([node])
            for (const node of batch.filter(usesUntitled)) failures.set(node.id,"Предыдущий Untitled не ответил вовремя. Повторите дозагрузку после завершения загрузок в Figma.")
            continue
          }
          const retry = retries.has(batch[0].id)
          const progress = text => meter.stage(text + " · " + (batch[0].name || "Untitled · " + batch[0].id))
          progress("Выделяю слои…")
          try {
            const files = await automaticImages(tabId,data,batch,progress,job,retry)
            if (job.stopped) break
            progress("Записываю PNG…")
            const problems = await saveBatch(dir,batch,files,meter.saved,job)
            if (job.stopped) break
            const missing = batch.filter(node => !node.image)
            if (missing.length && batch.length > 1) {
              // Finish the main pass before retrying omitted layers individually.
              for (const node of missing) {
                retries.add(node.id)
                queue.push([node])
              }
            } else {
              issues.push(...problems)
            }
            failed = 0
          } catch (error) {
            if (job.stopped) break
            if ((error.selectionFailed || error.retrySmaller) && batch.length > 1) {
              const middle = Math.ceil(batch.length/2)
              queue.splice(index+1,0,batch.slice(0,middle),batch.slice(middle))
              continue
            }
            if (error.timedOut && batch.some(usesUntitled)) unnamedTimeout = true
            for (const node of batch) failures.set(node.id,error.message)
            issues.push(batch[0].breadcrumb.join(" / ") + " [" + batch[0].id + "] — " + error.message)
            if (retry && error.timedOut) continue
            if (/исходную страницу/.test(error.message)) throw error
            if (++failed >= 3) break
          }
        }
      }
      let current = data.activePageId
      async function switchTo(pageId) {
        if (current === pageId) return
        const [change] = await chrome.scripting.executeScript({
          target:{tabId},func:switchExportPage,args:[data.base,current,pageId]
        })
        if (change?.result !== "") throw Error(change?.result || "Страница недоступна.")
        current = pageId
      }
      try {
        // All pages get their screens before any optional overview exports.
        for (const kind of ["screen","block"]) {
          if (job.stopped) break
          const phase = batches.filter(batch => batch[0].kind === kind)
          const pages = [...new Set(phase.map(batch => batch[0].pageId))]
          for (const [i,pageId] of pages.entries()) {
            if (job.stopped) break
            const page = chosen.find(node => node.id === pageId)
            const label = kind === "screen" ? "Экраны" : "Обзоры блоков"
            statusText(label + " · страница " + (i+1) + " из " + pages.length + " · " + page.name)
            meter.stage("Открываю страницу…")
            await switchTo(pageId)
            const queue = phase.filter(batch => batch[0].pageId === pageId)
            if (kind === "block") queue.sort((a,b) => b[0].level - a[0].level)
            await exportPage(queue)
          }
        }
      } catch (error) {
        issues.push("Экспорт страниц прерван. " + error.message)
      } finally {
        try {
          await switchTo(data.activePageId)
        } catch (error) {
          issues.push("Не удалось вернуть исходную страницу. " + error.message)
        }
      }
    }
    get("stop").disabled = true
    activeExport = null
    if (job.stopped) {
      report.stopped = true
      issues.unshift("Выгрузка остановлена пользователем.")
    }
    meter.stage("Записываю структуру, ссылки и галерею…")
    await saveTree(dir,chosen,plan)
    report.imagePageIds = plan.pageIds
    report.imagePageId = plan.pageIds.length === 1 ? plan.pageIds[0] : null
    report.expectedImages = images.length
    report.skippedOverviews = meta.includeOverviews ? 0 : plan.groups.length
    report.savedImages = images.filter(node => node.image).length
    report.missingImages = images.filter(node => !node.image).map(node => node.id)
    report.missingDetails = images.filter(node => !node.image).map(node => ({
      id:node.id, name:node.name, url:node.url, path:node.breadcrumb,
      reason:failures.get(node.id) || (job.stopped ? "Выгрузка остановлена." : "PNG не получен или не сопоставлен. Проверьте issues в export-report.json.")
    }))
    if (report.missingImages.length) issues.push("Нет картинок для " + report.missingImages.length + " объектов")
    get("batch").hidden = !images.some(node => node.level === 1 && !node.image)
    await write(dir,"gallery.html",gallery(images,chosen))
    await write(dir,"screens.html",screenIndex(chosen))
    await write(dir,"hierarchy.md",markdown(chosen))
    await write(dir,"manifest.json",JSON.stringify({...meta,nodes:chosen,issues},null,2))
    meter.stage("Сохраняю итоговый отчёт…")
    await write(dir,"export-report.json",JSON.stringify(report,null,2))
    statusText(resumeDir ? name : folder.name + "/" + name)
    const missing = report.missingDetails
    const details = missing.slice(0,2).map(item =>
      (item.path.filter(Boolean).join(" / ") || "Слой") + " [" + item.id + "] — " + item.reason)
    if (missing.length) details.push("Ссылки на слои — gallery.html. Подробности — export-report.json → missingDetails.")
    else if (issues.length) details.push(issues[0])
    else details.push("Откройте gallery.html в папке выгрузки.")
    notify((job.stopped ? "Экспорт остановлен" : missing.length ? "Экспорт выполнен частично" :
      issues.length ? "Все PNG сохранены. Есть замечания к структуре" : "✓ Всё сохранено") +
      "\nОбъектов " + chosen.length + " · картинок " + report.savedImages + " из " + images.length +
      "\n" + details.join("\n"), issues.length > 0)
  } catch (error) {
    statusText("Сохранение остановлено.")
    if (error.name === "NotFoundError" || error.name === "NotAllowedError") {
      folder = null
      get("changeFolder").hidden = true
    }
    notify("Ошибка сохранения\n" + name + " · " + error.message, true)
  } finally {
    activeExport = null
    meter.stop()
    get("scan").textContent = "Сканировать"
    controls.forEach(el => el.disabled = false)
  }
}
if (!tabId) {
  get("scan").disabled = true
  statusText("Запустите расширение со вкладки Figma Design.")
}
