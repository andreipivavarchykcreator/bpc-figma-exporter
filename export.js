// Runs in the Figma tab for one verified native export.
async function exportSelection(base, pageId, roots, token, timeoutMs) {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
  const expected = new Map(roots.map(item => [item.id,item.name]))
  // Layers can show an empty name while Properties and the download use
  // "Untitled". Never use that alias to identify a row or a batch.
  const unnamed = roots.length === 1 && !roots[0].name
  if (roots.length > 1 && roots.some(item => !item.name)) {
    return {error:"Выгрузите слои без названия по одному.",retrySmaller:true}
  }
  function selectionMatches() {
    const current = document.querySelector('[data-page-row-id] [aria-current="page"]')
    if (location.origin + location.pathname !== base || current?.closest("[data-page-row-id]")?.dataset.pageRowId !== pageId) return false
    const selected = [...document.querySelectorAll('[data-fpl-tree-row-index][aria-selected="true"]')]
    return selected.length === expected.size && selected.every(row => {
      const label = row.querySelector('[data-testid$="-layers-panel-row"]')
      const id = label?.dataset.testid.split("-layers-panel-row")[0]
      return label && expected.get(id) === label.textContent.trim()
    })
  }
  const visible = el => el.getBoundingClientRect().width > 0 && !el.closest('[aria-hidden="true"]')
  const buttons = () => [...document.querySelectorAll("button")].filter(el =>
    !el.disabled && el.getAttribute("aria-disabled") !== "true" && visible(el))
  const named = (el,text) => el.textContent.trim() === text || el.getAttribute("aria-label") === text
  const label = unnamed ? "Untitled" : roots.length === 1 ? roots[0].name : roots.length + " layers"
  // Figma treats slashes as folder separators, including in section names.
  const normalize = value => value.trim().replace(/\s+/g," ")
  const leaf = label.split("/").at(-1).trim()
  // Figma can export just one visible layer from a multi-selection.
  // Don't intercept unrelated PNGs or relabel a late download as the next layer.
  const fileKey = name => normalize(name.normalize("NFC")).replace(/[:*?"<>|\\]/g,"_").toLowerCase()
  const names = new Set(roots.map(item => fileKey((item.name || "Untitled").split("/").at(-1))))
  function expectedDownload(name) {
    if (/\.zip$/i.test(name)) return true
    if (!/\.png$/i.test(name)) return false
    const stem = fileKey(name.slice(0,-4))
    return names.has(stem) || names.has(stem.replace(/@[\d.]+x$/,""))
  }
  let switched = false, opened = false, added = false
  let diagnostic
  let action
  for (let attempt=0; attempt<40; attempt++) {
    await wait(100)
    if (globalThis.bpcStoppedExport === token) return {cancelled:true}
    if (!selectionMatches()) return {error:"Выделение изменилось. Повторите сканирование."}
    const properties = [...document.querySelectorAll('[role="tab"]')].find(el =>
      visible(el) && (named(el,"Properties") || /^(Properties\s*){1,2}$/.test(el.textContent.trim())))
    if (properties?.getAttribute("aria-selected") === "false") {
      if (!switched) properties.click()
      switched = true
      diagnostic = "Не удалось открыть вкладку Properties."
      continue
    }
    const available = buttons()
    const button = text => available.find(el => named(el,text))
    const formats = [...document.querySelectorAll('[role="combobox"]')].filter(el =>
      visible(el) && (el.dataset.tooltip === "Export file type" ||
      el.getAttribute("aria-label") === "Export file type" ||
      el.closest('[role="gridcell"]')?.textContent.includes("Export file type")))
    action = button("Export " + label)
    if (!action && roots.length === 1 && leaf) {
      action = available.find(el => normalize(el.textContent) === "Export " + normalize(leaf))
    }
    // Properties can truncate the entire path BEFORE removing folders.
    // Keep the full Layers ID/name check above and require a unique action.
    if (!action && roots.length === 1 && attempt >= 3) {
      const actions = available.filter(el => /^Export /.test(normalize(el.textContent)))
      const short = label.slice(0,64)
      const variants = [short,short.split("/").at(-1),leaf.slice(0,64)]
      if (label.length > 64 && actions.length === 1 && variants.some(name =>
        name.trim() && normalize(actions[0].textContent) === "Export " + normalize(name))) {
        action = actions[0]
      }
    }
    if (formats.length && action) {
      if (formats.length !== 1 || formats[0].textContent.trim() !== "PNG") {
        return {error:"В Properties → Export оставьте один формат PNG и повторите сохранение."}
      }
      break
    }
    const actual = available.find(el => /^Export /.test(el.textContent.trim()))
    diagnostic = action ? "Кнопка найдена, но поле Export file type недоступно." :
      "Ожидалась кнопка Export " + label + ". В Properties видна " +
      (actual?.textContent.trim() || (button("Export") ? "только секция Export" : "панель без Export")) + "."
    action = null
    // Wait for Properties to catch up with Layers. Only add a viewer-local
    // preset when the collapsed header is still present in read-only mode.
    if (attempt >= 2 && !formats.length && !actual && button("Export")) {
      if (!added && button("Ask to edit") && button("Add export settings")) {
        button("Add export settings").click()
        added = true
      } else if (!opened && (!added || attempt >= 15)) {
        button("Export").click()
        opened = true
      }
    }
  }
  if (!action) return {error:diagnostic, retrySmaller:true}

  // Figma downloads through a temporary anchor, sometimes detached from the DOM.
  // Retain a short-lived URL for the extension, then restore both browser methods.
  const proto = HTMLAnchorElement.prototype
  const click = proto.click
  const dispatch = proto.dispatchEvent
  const ownDispatch = Object.hasOwn(proto,"dispatchEvent")
  let timer
  let captured = false
  let finish
  const result = new Promise(resolve => { finish = resolve })
  const cancel = () => finish({cancelled:true})
  function take(anchor) {
    if (captured || !selectionMatches()) return false
    if (!expectedDownload(anchor.download)) return false
    if (!anchor.href.startsWith("blob:" + location.origin + "/") && !/^data:(image\/png|application\/zip);base64,/.test(anchor.href)) return false
    captured = true
    fetch(anchor.href).then(response => response.blob()).then(blob => {
      const url = URL.createObjectURL(blob)
      setTimeout(() => URL.revokeObjectURL(url), 180000)
      finish({url,size:blob.size,name:anchor.download})
    }).catch(() => finish({error:"Не удалось получить файл из Figma."}))
    return true
  }
  function handleClick() {
    if (!take(this)) return click.call(this)
  }
  function handleDispatch(event) {
    if (event.type === "click" && take(this)) return true
    return dispatch.call(this,event)
  }
  try {
    window.addEventListener("bpc-stop-" + token,cancel)
    proto.click = handleClick
    proto.dispatchEvent = handleDispatch
    timer = setTimeout(() => finish({error:"Figma не передала файл за " + timeoutMs/1000 +
      " секунд. Проверьте видимость слоя и загрузки Chrome.",retrySmaller:true,timedOut:true}),timeoutMs)
    action.click()
    return await result
  } finally {
    clearTimeout(timer)
    window.removeEventListener("bpc-stop-" + token,cancel)
    if (proto.click === handleClick) proto.click = click
    if (proto.dispatchEvent === handleDispatch) {
      if (ownDispatch) proto.dispatchEvent = dispatch
      else delete proto.dispatchEvent
    }
  }
}

// Transfer bounded chunks so a large design never becomes one huge JSON message.
async function readExport(url, start, end, last) {
  if (!url.startsWith("blob:" + location.origin + "/")) throw Error("Источник выгрузки изменился.")
  const response = await fetch(url,{headers:{Range:"bytes=" + start + "-" + (end-1)}})
  if (!response.ok) throw Error("Не удалось прочитать выгрузку.")
  const blob = await response.blob()
  // Do not retain hundreds of completed PNGs in the Figma tab. The capture
  // timer still releases URLs when a transfer is interrupted.
  if (last) URL.revokeObjectURL(url)
  const chunk = response.status === 206 ? blob : blob.slice(start,end)
  return new Promise((resolve,reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result.split(",")[1])
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(chunk)
  })
}

// Selection and download interception run in different scripting worlds.
// The token also covers a stop arriving before the click listener is installed.
async function stopExport(tabId, token) {
  await Promise.allSettled(["ISOLATED","MAIN"].map(world => chrome.scripting.executeScript({
    target:{tabId},world,args:[token],func: id => {
      globalThis.bpcStoppedExport = id
      window.dispatchEvent(new Event("bpc-stop-" + id))
    }
  })))
}

// Injected separately. Never switch files, or override a manual page change.
async function switchExportPage(base, from, to) {
  const pages = () => [...document.querySelectorAll("[data-page-row-id]")]
  const current = () => pages().find(row => row.querySelector('[aria-current="page"]'))?.dataset.pageRowId
  const sameFile = () => location.origin + location.pathname === base
  if (!sameFile()) return "Вкладка Figma изменилась."
  if (current() === to) return ""
  if (current() !== from) return "Активная страница изменилась."
  const button = pages().find(row => row.dataset.pageRowId === to)?.querySelector("button")
  if (!button) return "Страница недоступна в Pages."
  const firstLayer = () => document.querySelector('[data-fpl-tree-row-index] [data-testid$="-layers-panel-row"]')?.dataset.testid
  const before = firstLayer()
  button.click()
  for (let attempt=0; attempt<60; attempt++) {
    await new Promise(resolve => setTimeout(resolve,100))
    if (!sameFile()) return "Вкладка Figma изменилась."
    const first = firstLayer()
    if (current() === to && first && first !== before) return ""
  }
  return "Не удалось подтвердить смену страницы в Layers."
}

async function automaticImages(tabId, data, images, progress, job, retry) {
  const target = {tabId}
  const pageId = images[0].pageId
  const picked = images.map(({id,name}) => ({id,name}))
  const [selection] = await chrome.scripting.executeScript({
    target,func:selectRange,args:[data.base,pageId,picked.map(item => item.id),images[0].ancestors,job.token]
  })
  if (job.stopped) return
  if (selection.result !== "") {
    const error = Error(selection.result || "Не удалось выделить блоки.")
    error.selectionFailed = true
    throw error
  }
  const seconds = images.some(node => node.kind === "block") ? 90 : retry ? 3 : 15
  const label = images[0].kind === "block" ? "Обзоры" : "Экраны"
  progress((retry ? "Повтор · " : "") + label + " (" + picked.length + ") · жду PNG до " + seconds + " с")
  const [capture] = await chrome.scripting.executeScript({
    target,world:"MAIN",func:exportSelection,args:[data.base,pageId,picked,job.token,seconds*1000]
  })
  if (job.stopped) return
  const file = capture.result
  if (file?.retrySmaller) throw Object.assign(Error(file.error),{retrySmaller:true,timedOut:file.timedOut})
  if (!file?.url || !Number.isSafeInteger(file.size) || file.size <= 0) throw Error(file?.error || "Файл не получен.")
  const chunks = []
  const step = 3 * 1024 * 1024
  for (let start=0; start<file.size; start+=step) {
    const end = Math.min(file.size,start+step)
    const [part] = await chrome.scripting.executeScript({target,func:readExport,args:[file.url,start,end,end===file.size]})
    if (job.stopped) return
    const raw = atob(part.result)
    if (raw.length !== end-start) throw Error("Файл получен частично.")
    const bytes = new Uint8Array(raw.length)
    for (let i=0; i<raw.length; i++) bytes[i] = raw.charCodeAt(i)
    chunks.push(bytes)
    progress("Получаю файл из Figma…")
  }
  const input = await unpackImages(new File(chunks,file.name))
  // saveBatch binds files by name. The panel retries just the unmatched
  // layers individually when Figma omits a hidden layer from a batch.
  if (!input.length || input.length > picked.length || input.some(file => imageType(file.name) !== "png")) {
    throw Object.assign(Error("Ожидалось PNG: " + picked.length + ", получено файлов: " + input.length),
      {retrySmaller:true})
  }
  // The exact selected ID and name have already been verified in Figma.
  if (picked.length === 1 && input.length === 1 && imageType(input[0].name) === "png") {
    if (/\.zip$/i.test(file.name)) {
      const leaf = (picked[0].name || "Untitled").split("/").at(-1).trim().replace(/[:*?"<>|\\]/g,"_")
      if (!bindImages([{...picked[0],name:leaf}],input).matched.get(picked[0].id)) {
        throw Error("Имя PNG в ZIP не совпадает с выбранным слоем.")
      }
    }
    if (picked[0].name) input[0].name = picked[0].name + ".png"
    else input[0].verifiedLayer = picked[0].id
  }
  return input
}
