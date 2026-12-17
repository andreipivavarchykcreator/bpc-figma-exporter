function planTree(nodes, source = nodes, includeOverviews = false) {
  const previous = new Map()
  const lastSibling = new Map()
  for (const node of source) {
    previous.set(node.id,lastSibling.get(node.parentId))
    lastSibling.set(node.parentId,node.id)
  }
  const branch = []
  const byParent = new Map()
  const groups = []
  for (const node of nodes) {
    branch.length = node.level
    branch.push(node)
    node.breadcrumb = branch.map(n => n.name)
    if (!node.level || branch[node.level-1].kind === "screen" ||
        (node.level > 1 && !branch[node.level-1].kind)) continue
    const block = /^(section|group|секция|группа)$/i.test(node.type)
    node.kind = block ? "block" : "screen"
    node.pageId = branch[0].id
    node.ancestors = branch.slice(1,-1).map(n => n.id)
    node.blockId = node.parentId
    const suffix = node.id.replace(/[^a-zA-Z0-9-]/g,"-")
    const parent = branch[node.level-1]
    // Chrome creates a temporary file beside the PNG. Reserve space for its
    // extension and the user's export root, which the folder picker hides.
    const remaining = 128 - (parent.directory?.length || 0) - suffix.length - 4
    const limit = Math.max(0,Math.min(block ? 30 : 40,remaining - (block ? 18 : 4)))
    const label = node.name.replace(/[\\/:*?"<>|\x00-\x1f#%]/g," ").trim()
      .slice(0,limit).replace(/[\uD800-\uDBFF]$/,"").replace(/[. ]+$/,"")
    const stem = suffix + (label ? " - " + label : "")
    node.directory = [parent.directory,block ? stem : ""].filter(Boolean).join("/")
    node.stem = block ? "overview" : stem
    if (block) {
      groups.push(node)
      if (!includeOverviews) continue
    }
    // Only batch adjacent siblings. A repeated filename starts a fresh selection.
    if (!byParent.has(node.parentId)) byParent.set(node.parentId,[])
    const batches = byParent.get(node.parentId)
    const last = batches.at(-1)
    const key = item => item.name.normalize("NFC").trim().toLowerCase()
    if (!last || !key(node) || !key(last[0]) || last[0].kind !== node.kind || last.length >= 6 || previous.get(node.id) !== last.at(-1).id ||
        (node.position && last.at(-1).position && node.position !== last.at(-1).position + 1) ||
        last.some(item => key(item) === key(node))) {
      batches.push([node])
    } else last.push(node)
  }
  const batches = [...byParent.values()].flat()
  const images = nodes.filter(node => node.kind === "screen" || (includeOverviews && node.kind === "block"))
  const pageIds = [...new Set(images.map(node => node.pageId))]
  return {groups,batches,images,pageIds}
}

async function folderAt(root, path) {
  let dir = root
  if (path) {
    for (const part of path.split("/")) dir = await dir.getDirectoryHandle(part,{create:true})
  }
  return dir
}

// Trust only paths regenerated from the fresh scan. Never use a manifest
// to choose folders, write paths, or the IDs to select in Figma.
async function resumeImages(dir,data,chosen,plan,job) {
  async function json(name) {
    try {
      const handle = await dir.getFileHandle(name)
      return JSON.parse(await (await handle.getFile()).text())
    } catch (error) {
      if (error.name === "NotFoundError") throw Error("Здесь нет " + name + ". Откройте саму папку Figma-… внутри рабочей папки и нажмите «Выбор папки».")
      throw Error("Не удалось прочитать " + name + ". " + error.message)
    }
  }
  const previous = await json("manifest.json")
  const report = await json("export-report.json")
  if (previous.base !== data.base || report.base !== data.base ||
      previous.scannedAt !== report.scannedAt || !Array.isArray(previous.nodes) ||
      previous.nodes.length !== chosen.length || chosen.some((node,i) => {
        const old = previous.nodes[i]
        return old?.id !== node.id || old.name !== node.name || old.parentId !== node.parentId ||
          old.type !== node.type || old.directory !== node.directory
      }) || report.expectedImages !== plan.images.length) {
    throw Error("Макет, набор слоёв или режим обзоров отличается от выгрузки. Проверьте выбор или сохраните в новую папку.")
  }
  const oldNodes = new Map(previous.nodes.map(node => [node.id,node]))
  const folders = new Map([["",dir]])
  async function existingFolder(path) {
    if (!folders.has(path)) {
      const parts = path.split("/")
      const name = parts.pop()
      const parent = await existingFolder(parts.join("/"))
      folders.set(path,await parent.getDirectoryHandle(name))
    }
    return folders.get(path)
  }
  const pending = []
  for (const node of plan.images) {
    if (job.stopped) return 0
    const old = oldNodes.get(node.id)
    if (!old.image) {
      pending.push([node])
      continue
    }
    const stems = [node.stem,node.stem.split(" - ")[0]]
    const stem = stems.find(value => [node.directory,value+".png"].filter(Boolean).join("/") === old.image)
    if (!stem) throw Error("Путь к PNG изменился. Сохраните в новую папку.")
    try {
      const folder = await existingFolder(node.directory)
      const handle = await folder.getFileHandle(stem+".png")
      if ((await handle.getFile()).size) {
        node.image = old.image
        node.sourceFile = old.sourceFile
        node.stem = stem
        continue
      }
    } catch (error) {
      if (error.name !== "NotFoundError") throw error
    }
    pending.push([node])
  }
  if (!pending.length) throw Error("Все PNG уже на месте. Папка не изменена.")
  plan.batches.splice(0,plan.batches.length,...pending)
  return plan.images.length - pending.length
}

async function saveBatch(dir, batch, files, onSaved, job) {
  // An unnamed layer can only be bound by a verified single-layer
  // automatic export. A manually imported Untitled.png has no identity.
  const single = batch.length === 1 && !batch[0].name && files.length === 1 &&
    files[0].verifiedLayer === batch[0].id && imageType(files[0].name) === "png"
  const {matched,issues} = single
    ? {matched:new Map([[batch[0].id,files[0]]]),issues:[]}
    : bindImages(batch,files)
  const folders = new Map()
  for (const node of batch) {
    if (job?.stopped) break
    const file = matched.get(node.id)
    if (!file) continue
    const extension = "." + imageType(file.name)
    if (!folders.has(node.directory)) folders.set(node.directory,await folderAt(dir,node.directory))
    const folder = folders.get(node.directory)
    let name = node.stem + extension
    try {
      await write(folder,name,file.blob)
    } catch (error) {
      if (error.name !== "NotFoundError") throw error
      // On long Windows paths, retry this image using just its unique ID.
      const short = node.stem.split(" - ")[0]
      try {
        if (short === node.stem) throw error
        name = short + extension
        await write(folder,name,file.blob)
        node.stem = short
      } catch (fallback) {
        if (fallback.name !== "NotFoundError") throw fallback
        issues.push("Не удалось записать " + node.id + ". Выберите папку с более коротким путём.")
        continue
      }
    }
    node.image = [node.directory,name].filter(Boolean).join("/")
    node.sourceFile = file.name
    onSaved?.()
  }
  return issues
}

async function saveTree(dir, nodes, plan) {
  const byId = new Map(nodes.map(node => [node.id,node]))
  const children = new Map()
  for (const node of nodes) {
    if (!node.kind) continue
    node.blockImage = byId.get(node.blockId)?.image
    if (!children.has(node.parentId)) children.set(node.parentId,[])
    children.get(node.parentId).push(node)
  }
  for (const group of plan.groups) {
    const contents = (children.get(group.id) || []).map(node => ({
      id:node.id,name:node.name,url:node.url,kind:node.kind,
      image:node.image?.slice(group.directory.length+1),
      block:node.kind === "block" ? node.directory.slice(group.directory.length+1) + "/block.json" : undefined
    }))
    const info = {id:group.id,name:group.name,url:group.url,breadcrumb:group.breadcrumb,
      image:group.image?.split("/").at(-1),children:contents}
    await write(await folderAt(dir,group.directory),"block.json",JSON.stringify(info,null,2))
  }
}
