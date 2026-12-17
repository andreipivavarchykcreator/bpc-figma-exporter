import {test} from "node:test"
import assert from "node:assert/strict"
import {readFileSync} from "node:fs"
import vm from "node:vm"

function fixture(names, extra = {}) {
  const context = vm.createContext({URL, Event, setTimeout, clearTimeout, ...extra})
  for (const name of names) {
    vm.runInContext(readFileSync(new URL(name + ".js",import.meta.url),"utf8"),context)
  }
  return context
}

test("skip hidden branches without Shift-selecting across them", async () => {
  const page = {textContent:"Page",getAttribute:()=>"0:1", querySelector:()=>true}
  const panel = {scrollTop:0,scrollHeight:128,clientHeight:128,offsetHeight:128, querySelectorAll:()=>rows}
  const rows = [0,0,1,0].map((level,i) => {
    const attrs = {"aria-level":level,"aria-rowindex":i+1,"aria-posinset":[1,2,1,3][i],"data-fpl-tree-row-index":i}
    return {parentElement:panel,style:{height:"32px",color:i===1?"var(--color-text-disabled)":""},
      hasAttribute:key=>key in attrs,getAttribute:key=>attrs[key]??null,
      querySelector:selector=>selector.includes("testid") ?
        {dataset:{testid:"1:"+i+"-layers-panel-row"},textContent:"Frame "+i} : null}
  })
  const ctx=fixture(["scan","hierarchy"],{
    location:new URL("https://www.figma.com/design/test"),getComputedStyle:()=>({overflowY:"auto"}),
    document:{title:"Test",querySelectorAll:s=>s.includes("page-row")?[page]:rows},
    chrome:{runtime:{sendMessage:async()=>{}}}
  })
  const data=await ctx.scanLayers("run","all")
  assert.equal(data.issues.length,0)
  assert.equal(data.skippedHidden,1)
  const {images,batches}=ctx.planTree(data.nodes)
  assert.equal(images.map(x=>x.id).join(","),"1:0,1:3")
  assert.equal(batches.length,2)
})

test("deep paths and Windows write failure preserve sibling images", async () => {
  const dir={getDirectoryHandle:async()=>dir}
  const ctx=fixture(["batch","hierarchy"],{write:async (_,name)=>{
    if (name.startsWith("1-4 - ")) throw new DOMException("Path too long","NotFoundError")
  }})
  const nodes=[{id:"0:1",level:0,name:"Page"}]
  for(let i=1;i<=5;i++) {
    const level=Math.min(i,4)
    nodes.push({id:"1:"+i,parentId:nodes[level-1].id,name:"Layer "+i+"x".repeat(60),
      type:i<4?"Section":"Frame",level})
  }
  const {images}=ctx.planTree(nodes)
  for(const item of images) assert.ok(item.directory.length+1+item.stem.length+4<=128)
  const batch=images.slice(-2)
  await ctx.saveBatch(dir,batch,batch.map(n=>({name:n.name+".png",blob:"png"})))
  assert.ok(batch[0].image.endsWith("/1-4.png"))
  assert.ok(batch[1].image.endsWith(".png"))
})

test("stop during a native export releases the click hooks and permits another run",async () => {
  class Anchor extends EventTarget {click() {}}
  const original=Anchor.prototype.click
  const w=new EventTarget()
  const item={id:"1:1",name:"Screen"}
  const element={getBoundingClientRect:()=>({width:100}),closest:()=>null,getAttribute:()=>null}
  const clicked=Promise.withResolvers()
  const btn={...element,textContent:"Export Screen",click:()=>clicked.resolve()}
  const format={...element,textContent:"PNG",dataset:{tooltip:"Export file type"}}
  const row={querySelector:()=>({dataset:{testid:item.id+"-layers-panel-row"},textContent:item.name})}
  const ctx=fixture(["export"],{
    window:w,HTMLAnchorElement:Anchor,location:new URL("https://www.figma.com/design/test"),
    document:{querySelector:()=>({closest:()=>({dataset:{pageRowId:"0:1"}})}),
      querySelectorAll:s=>s==="button"?[btn]:s.includes("combobox")?[format]:s.includes("tree-row")?[row]:[]},
    chrome:{scripting:{executeScript:async ({func,args})=>func(...args)}}
  })
  const run=(token,ms)=>ctx.exportSelection(ctx.location.href,"0:1",[item],token,ms)
  const first=run("a",90000)
  await clicked.promise
  await ctx.stopExport(1,"a")
  assert.ok((await first).cancelled)
  assert.equal(Anchor.prototype.click,original)
  assert.ok(!Object.hasOwn(Anchor.prototype,"dispatchEvent"))
  assert.ok((await run("b",5)).timedOut)
})

test("panel saves partial report on Stop and restarts with missing screens last",async()=>{
  const widgets=new Map()
  const get=id=>{
    if (!widgets.has(id)) widgets.set(id,{disabled:id==="stop",hidden:id==="stop"})
    return widgets.get(id)
  }
  for(const key of ["stop","save","scan"]) get(key)
  const reports=[]
  const folder={name:"Test",getDirectoryHandle:async()=>folder}
  const ctx=fixture(["batch","images","hierarchy","panel"],{
    window:new EventTarget(),location:{hash:"#1"},document:{getElementById:get,querySelectorAll:()=>[...widgets.values()]},
    chrome:{runtime:{onMessage:{addListener(){}}}},crypto,setInterval,clearInterval,
    stopExport(){}, dir:folder
  })
  ctx.write=async(_,name,content)=>{if(name==="export-report.json") reports.push(JSON.parse(content))}
  vm.runInContext(`
    folder=dir
    data={activePageId:"p",issues:[],nodes:[
      {id:"p",name:"Page",level:0},
      ...["A","B","B"].map((name,i)=>({id:String(i),parentId:"p",name,level:1,type:"Frame"}))
    ]}
    checks=data.nodes.map(()=>({checked:true}))
  `,ctx)
  const calls=[]
  let stopping=true
  ctx.automaticImages=async (tab,data,batch,progress,job,retry)=>{
    calls.push([batch.map(n=>n.id).join(","),retry])
    if(stopping && batch[0].id==="2"){
      assert.equal(get("stop").hidden,false)
      get("stop").onclick()
      return
    }
    return [{name:batch[0].name+".png",blob:"png"}]
  }
  await get("save").onclick()
  assert.equal(reports[0].stopped,true)
  assert.equal(reports[0].savedImages,1)
  assert.equal(get("stop").hidden,true)
  assert.equal(get("save").disabled,false)
  assert.equal(get("scan").disabled,false)
  stopping=false
  calls.length=0
  await get("save").onclick()
  assert.deepEqual(calls,[["0,1",false],["2",false],["1",true]])
  assert.equal(reports[1].savedImages,3)
  assert.equal(reports[1].issues.length,0)
})

test("export selected pages from Cover and restore it, including when Cover is unchecked",async()=>{
  const widgets=new Map()
  const get=id=>{
    if (!widgets.has(id)) widgets.set(id,{disabled:id==="stop",hidden:id==="stop"})
    return widgets.get(id)
  }
  for(const key of ["stop","save","scan"]) get(key)
  const folder={name:"Test",getDirectoryHandle:async()=>folder}
  const out={}
  let current="cover"
  const visited=[]
  const exported=[]
  const names=["cover","design"]
  const pages=names.map(id=>({dataset:{pageRowId:id},querySelector:s=>s==="button"
    ? {click(){current=id;visited.push(id)}} : current===id ? {} : null}))
  const ctx=fixture(["batch","images","hierarchy","export","panel"],{
    window:new EventTarget(),location:new URL("https://www.figma.com/design/test#1"),
    document:{getElementById:get,querySelectorAll:s=>s.includes("page-row")?pages:[...widgets.values()],
      querySelector:()=>({dataset:{testid:current+"-layers-panel-row"}})},
    chrome:{runtime:{onMessage:{addListener(){}}},scripting:{
      executeScript:async ({func,args})=>[{result:await func(...args)}]
    }},crypto,setInterval,clearInterval,dir:folder
  })
  ctx.write=async(_,name,content)=>{out[name]=content}
  vm.runInContext(`
    folder=dir
    data={base:"https://www.figma.com/design/test",activePageId:"cover",issues:[],nodes:[
      {id:"cover",name:"Cover",level:0},
      {id:"thumb",name:"Thumbnail",parentId:"cover",level:1,type:"Frame"},
      {id:"design",name:"Design",level:0},
      {id:"section",name:"Cards",parentId:"design",level:1,type:"Section"},
      {id:"a",name:"A / Result",parentId:"section",level:2,type:"Auto layout"},
      {id:"b",name:"B / Result",parentId:"section",level:2,type:"Frame"}
    ]}
    checks=data.nodes.map(()=>({checked:true}))
    update()
  `,ctx)
  ctx.automaticImages=async (tab,data,batch)=>{
    assert.ok(batch.every(item=>item.pageId===current))
    exported.push(...batch.map(item=>item.id))
    return batch.map(n=>({name:n.name.replace(" / ","/")+".png",blob:n.id})).reverse()
  }
  assert.match(get("count").textContent,/картинок 3/)
  await get("save").onclick()
  assert.deepEqual(visited,["design","cover"])
  assert.deepEqual(exported,["thumb","a","b"])
  const report=JSON.parse(out["export-report.json"])
  assert.deepEqual(report.imagePageIds,names)
  assert.equal(report.savedImages,3)
  assert.equal(report.skippedOverviews,1)
  assert.deepEqual(report.missingImages,[])
  assert.equal(JSON.parse(out["block.json"]).children.length,2)
  assert.doesNotMatch(out["gallery.html"],/PNG отсутствует/)
  assert.deepEqual(report.issues,[])
  assert.match(out["screens.html"],/Thumbnail/)
  assert.match(out["screens.html"],/A \/ Result/)
  assert.equal(out["a - A   Result.png"],"a")
  get("overviews").checked=true
  get("overviews").onchange()
  assert.match(get("count").textContent,/картинок 4/)
  exported.length=0
  vm.runInContext("checks[0].checked=checks[1].checked=false;update()",ctx)
  assert.equal(get("save").disabled,false)
  assert.match(get("count").textContent,/картинок 3/)
  await get("save").onclick()
  const single=JSON.parse(out["export-report.json"])
  assert.deepEqual(exported,["a","b","section"])
  assert.equal(single.skippedOverviews,0)
  assert.equal(out["overview.png"],"section")
  assert.equal(single.imagePageId,"design")
  assert.equal(single.savedImages,3)
  assert.doesNotMatch(out["screens.html"],/Thumbnail/)
  assert.equal(current,"cover")
})

test("visible neighbouring screens do not require scrolling back to their parents",async()=>{
  let scrolls=0
  const panel={clientHeight:512,scrollHeight:24000,get scrollTop(){return 12000},
    set scrollTop(value){scrolls++},getBoundingClientRect:()=>({top:0})}
  let active=[]
  const rows=["1:2","1:3"].map((id,i)=>{
    const target={dataset:{testid:id+"-layers-panel-row"},querySelector:()=>null,
      getBoundingClientRect:()=>({top:30+i*32,left:30}),dispatchEvent(event){
        if(event.type==="click") active=event.shiftKey?rows:[rows[i]]
      }}
    return {parentElement:panel,dataset:{fplTreeRowIndex:String(380+i)},
      getAttribute:key=>key==="aria-level"?"3":null,hasAttribute:()=>false,
      querySelector:()=>target,getBoundingClientRect:target.getBoundingClientRect}
  })
  class Mouse {constructor(type,options){this.type=type;this.shiftKey=options.shiftKey}}
  const ctx=fixture(["batch"],{MouseEvent:Mouse,PointerEvent:Mouse,window:{},
    getComputedStyle:()=>({overflowY:"scroll"}),location:new URL("https://www.figma.com/design/test"),
    document:{querySelector:()=>({closest:()=>({dataset:{pageRowId:"page"}})}),
      querySelectorAll:s=>s.includes("aria-selected")?active:rows}})
  const result=await ctx.selectRange(ctx.location.href,"page",["1:2","1:3"],["g","h","i"],"test")
  assert.equal(result,"")
  assert.equal(scrolls,0)
  assert.equal(active.length,2)
})

test("overview phase never shares a Shift range with a screen",()=>{
  const ctx=fixture(["hierarchy"])
  const page={id:"p",level:0,name:"Design"}
  const nodes=[page,...["Frame","Section","Frame"].map((type,i)=>({
    id:String(i),parentId:"p",level:1,name:type+i,type
  }))]
  const fast=ctx.planTree(structuredClone(nodes))
  assert.equal(fast.groups.length,1)
  assert.equal(fast.images.length,2)
  assert.equal(fast.batches.length,2)
  const full=ctx.planTree(nodes,nodes,true)
  assert.equal(full.images.length,3)
  assert.equal(full.batches.length,3)
})

test("Properties truncates paths before showing only the final segment", async () => {
  class Anchor extends EventTarget {click() {}}
  const w=new EventTarget()
  const item={id:"1:1",name:""}
  const element={getBoundingClientRect:()=>({width:100}),closest:()=>null,getAttribute:()=>null}
  let clicks=0
  const btn={...element,textContent:"",click:()=>{clicks++;w.dispatchEvent(new Event("bpc-stop-t"))}}
  const format={...element,textContent:"PNG",dataset:{tooltip:"Export file type"}}
  const row={querySelector:()=>({dataset:{testid:item.id+"-layers-panel-row"},textContent:item.name})}
  const ctx=fixture(["export"],{
    window:w,HTMLAnchorElement:Anchor,location:new URL("https://www.figma.com/design/test"),
    setTimeout:fn=>queueMicrotask(fn),clearTimeout:()=>{},
    document:{querySelector:()=>({closest:()=>({dataset:{pageRowId:"0:1"}})}),
      querySelectorAll:s=>s==="button"?[btn]:s.includes("combobox")?[format]:s.includes("tree-row")?[row]:[]}
  })
  const run=()=>ctx.exportSelection(ctx.location.href,"0:1",[item],"t",5000)
  for(const [name,actual] of [
    ["Cheque / Stop cheques / Account details - Current account (entry)","Account details - Current account (entry"],
    ["Cards / Cheque book requests / Account details - Current account (entry)","Account details - Current account"],
    ["Accounts / Usage limits / Account details - Current account (entry)","Account details - Current account (ent"],
    ["Cards / Order physical card / Card details - Virtual card (entry)","Card details - Virtual card (entry"]
  ]){
    item.name=name
    btn.textContent="Export  "+actual
    await run()
  }
  assert.equal(clicks,4)
  btn.textContent="Export  Card details - Virtual"
  assert.ok((await run()).error)
  assert.equal(clicks,4)
})

test("resume checks prior structure, reuses saved files and queues only gaps",async()=>{
  const ctx=fixture(["hierarchy"])
  const data={base:"test"}
  const chosen=[{id:"p",level:0,name:"Page"},...["A","B","C"].map(name=>({
    id:name,name,parentId:"p",level:1,type:"Frame"
  }))]
  const plan=ctx.planTree(chosen)
  const previous={...data,nodes:structuredClone(chosen)}
  previous.nodes[1].image="A - A.png"
  previous.nodes[2].image="B - B.png"
  const dir={getFileHandle:async name=>({getFile:async()=>({
    size:name==="B - B.png"?0:100,
    text:async()=>JSON.stringify(name==="manifest.json"?previous:{...data,expectedImages:3})
  })})}
  assert.equal(await ctx.resumeImages(dir,data,chosen,plan,{}),1)
  assert.equal(plan.batches.flat().map(n=>n.name).join(","),"B,C")
  previous.nodes[1].image="../outside.png"
  await assert.rejects(ctx.resumeImages(dir,data,chosen,plan,{}),/Путь/)
  previous.nodes[1].name="Changed"
  await assert.rejects(ctx.resumeImages(dir,data,chosen,plan,{}),/отличается/)
})

test("unnamed layers use verified individual Untitled exports and distinct paths",async()=>{
  let selected
  const files=new Map()
  class Anchor extends EventTarget {click(){throw Error("unexpected download")}}
  const element={getBoundingClientRect:()=>({width:100}),closest:()=>null,getAttribute:()=>null}
  const button={...element,textContent:"Export Untitled",click(){
    const a=new Anchor()
    a.download="Untitled.png"
    a.href="data:image/png;base64,"+btoa(selected)
    a.click()
  }}
  const format={...element,textContent:"PNG",dataset:{tooltip:"Export file type"}}
  const row={querySelector:()=>({dataset:{testid:selected+"-layers-panel-row"},textContent:" "})}
  const location=new URL("https://www.figma.com/design/test")
  const ctx=fixture(["batch","hierarchy","export"],{
    window:new EventTarget(),HTMLAnchorElement:Anchor,location,fetch,File,atob,
    setTimeout:(fn,ms)=>ms===180000?null:setTimeout(fn,ms),
    document:{querySelector:()=>({closest:()=>({dataset:{pageRowId:"p"}})}),
      querySelectorAll:s=>s==="button"?[button]:s.includes("combobox")?[format]:s.includes("tree-row")?[row]:[]},
    chrome:{scripting:{executeScript:async ({func,args})=>{
      if(func.name==="selectRange"){selected=args[2][0];return [{result:""}]}
      if(func.name==="readExport"){
        const [url]=args
        const result=btoa(await (await fetch(url)).text())
        URL.revokeObjectURL(url)
        return [{result}]
      }
      return [{result:await func(...args)}]
    }}},
    write:async(_,path,blob)=>files.set(path,await blob.text())
  })
  const nodes=[{id:"p",level:0,name:"Demo"},...["A","","","B"].map((name,i)=>({
    id:"1:"+i,name,parentId:"p",level:1,type:"Frame"
  }))]
  const plan=ctx.planTree(nodes)
  assert.equal(plan.batches.length,4)
  const data={base:location.href}
  const job={token:"sample"}
  for(const batch of plan.batches.slice(1,3)){
    const input=await ctx.automaticImages(1,data,batch,()=>{},job,false)
    await ctx.saveBatch({},batch,input,()=>{},job)
  }
  assert.deepEqual([...files],[["1-1.png","1:1"],["1-2.png","1:2"]])
  const bad=await ctx.exportSelection(data.base,"p",[nodes[2]],job.token,500)
  assert.match(bad.error,/Выделение/)
  await ctx.saveBatch({},[nodes[2]],[{name:"Untitled.png",blob:new Blob(["unrelated"])}])
  assert.equal(files.get("1-1.png"),"1:1")
})

test("a late unnamed download cannot be assigned to the next layer",async()=>{
  const widgets=new Map()
  const get=id=>{
    if(!widgets.has(id)) widgets.set(id,{disabled:false,hidden:false})
    return widgets.get(id)
  }
  let report
  const calls=[]
  const folder={name:"Test",getDirectoryHandle:async()=>folder}
  const ctx=fixture(["batch","images","hierarchy","panel"],{
    window:new EventTarget(),location:{hash:"#1"},document:{getElementById:get,querySelectorAll:()=>[...widgets.values()]},
    chrome:{runtime:{onMessage:{addListener(){}}}},crypto,setInterval,clearInterval,dir:folder
  })
  ctx.write=async(_,name,content)=>{if(name==="export-report.json") report=JSON.parse(content)}
  vm.runInContext(`
    folder=dir
    data={activePageId:"p",issues:[],nodes:[
      {id:"p",name:"Page",level:0},
      ...["","","Other"].map((name,i)=>({id:String(i),parentId:"p",name,level:1,type:"Frame"}))
    ]}
    checks=data.nodes.map(()=>({checked:true}))
  `,ctx)
  ctx.automaticImages=async(_,data,batch)=>{
    calls.push(batch[0].id)
    if(!batch[0].name) throw Object.assign(Error("test timeout"),{timedOut:true})
    return [{name:"Other.png",blob:"png"}]
  }
  await get("save").onclick()
  assert.deepEqual(calls,["0","2"])
  assert.deepEqual(report.missingImages,["0","1"])
  assert.match(report.missingDetails[1].reason,/Untitled/)
  assert.match(get("notice").textContent,/test timeout/)
})
