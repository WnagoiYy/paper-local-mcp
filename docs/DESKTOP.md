# Paper 桌面操作

paper_local 的 stdio 服务默认处理本地草稿、桌面检查快照和公开填充图片预览，另有实验性的浏览器配对入口。操作用户打开的 Paper 桌面端时，使用 Codex 电脑操作宿主中的第二个 MCP 会话。它通过内存传输调用桌面适配器，无需端口、令牌、Paper CLI 或剪贴板。

下文的桌面操作均需要电脑操作宿主。[Windows 前台文字实验](WINDOWS-TEXT.md#桌面批量更新) 另为允许原生输入的独立宿主提供单行 Unicode 替换。快照预览中 requiresWindowsText=true 的修改依赖该模块。默认桌面会话不启用，未在真实 Paper 上验证写入。

## 在 Codex 中连接

先读取并遵守电脑操作技能。桌面操作只能使用 node_repl 下的 @oai/sky。用 js_add_node_module_dir 添加项目内的 node_modules 绝对路径。示例路径为 C:/projects/paper-local-mcp/node_modules。

在 node_repl 初始化 sky 和列出候选窗口，检查结果后继续。

~~~js
if(!globalThis.sky){const {sky}=await import('@oai/sky');globalThis.sky=sky}
globalThis.candidates=(await sky.list_windows()).filter(w=>/\\Paper\.exe$/i.test(w.app))
nodeRepl.write(candidates)
~~~

确认目标窗口唯一时，加载适配器。项目移动后更新路径。

~~~js
if(candidates.length!==1)throw Error('Select one Paper window')
globalThis.targetPaper=await sky.get_window(candidates[0])
globalThis.paperUI=await (await import('file:///C:/projects/paper-local-mcp/desktop.mjs')).openDesktop(sky,targetPaper,{downloads:'C:/Users/example/Downloads'})
globalThis.inspectPaper=async(name='get_selection',args={})=>{
 const {image,...result}=await paperUI.call(name,args)
 globalThis.paperImage=image
 globalThis.observation=result.after??result
 nodeRepl.write(result)
}
globalThis.editPaper=(name,args={})=>inspectPaper(name,{...args,revision:observation.revision,file:observation.file,page:observation.page})
await inspectPaper()
~~~

图片工具返回的二进制内容保存在 paperImage，检查结果时只打印元数据，避免输出整段 Base64。

### 按主题读取独立指南

桌面会话和普通 stdio 客户端都提供 get_guide。输入 topic，直接返回 Markdown 文本。读取指南不访问画布，也不会使当前 revision 失效。主指南根据当前入口说明适用的操作。其他主题使用相同的本地内容。

~~~js
nodeRepl.write(await paperUI.call('get_guide', {topic:'mobile-status-bar'}))
~~~

| 主题 | 内容 |
|---|---|
| paper-mcp-instructions | 设计、编辑、复查和交付 |
| mobile-status-bar | 390 × 44 [可编辑状态栏](../examples/MobileStatusBar.jsx)，包含时间、网络与电量 |
| figma-import | 按源设计参数重建图层，暂不能直接解析 .fig |
| image-generation | 独立素材准备与图片填充读取，不调用 paper-gen:// |
| components/using | 查找组件、放置实例、核对覆盖 |
| components/creating | 静态函数组件与创建预检 |
| components/extracting | 从已有父层提取组件 |
| components/breaking-changes | 影响范围、版本迁移和复查 |
| components/shaders | 桌面着色器使用步骤 |
| components/shaders/StaticMeshGradient | 静态渐变参数、单位和可预检的 JSX |

## 本地工作标记

同一进程里使用同一个 sky 对象创建的桌面会话可在 get_basic_info 的 workingNodes.rows 查看当前页上的近期编辑。mine 标明是否属于本会话。部分已核对的批量样式、文字、图层操作、画板创建、子层插入、重置覆盖和着色器编辑会留下标记。预检和单纯读取不产生标记。

~~~js
const current = await paperUI.call('get_basic_info', { fileId })
const nodeIds = current.workingNodes.rows.filter(row => row.mine).map(row => row.nodeId)
if (nodeIds.length) {
  const done = await paperUI.call('finish_working_on_nodes', { fileId, nodeIds })
  nodeRepl.write([done.released, done.remaining])
}
~~~

省略 nodeIds 可清除当前会话在该文件所有页面的标记。其他会话的标记不会被清除。标记五分钟后失效，关闭会话时立即清除。图层列表变化后，旧引用不会显示在新列表中。标记只用于本地提示，不锁定节点，不会显示在 Paper 画布上。此操作不检查设计结果，仍需单独核对编辑效果。

## 在普通 MCP 客户端查询和准备修改

1. 在桌面会话完成一次 [inspect_subtree](#按需读取已有画板)，确认 finished 和 verifiedRange 都为 true。执行 `const packet = paperUI.inspectionPacket(scan.inspectionId)`。这个方法只打包已检查的分支，包含正文、图层名、节点引用和可见属性。它不包含窗口句柄、原始辅助功能树、截图、图片源地址或可控制界面的索引。
2. 通过调用方把这个对象作为 `{packet}` 传给 paper_local 的 desktop_import。桌面宿主和普通客户端之间没有常驻连接。工具只把最近一次成功导入的记录保留在服务进程内存中，最多 100 行。调用方如记录工具参数，日志中可能有设计正文。不要把数据包发给外部服务。
3. 查询传 fileId 和 inspectionId。get_basic_info 返回检查范围、rootNodeId、nodeCount 和 finishedAt。get_node_info、get_computed_styles、get_children、get_tree_summary 用 nodeIds 数组。get_jsx 和 export_jsx 用 nodeId。find_nodes 可以按名称、正文、样式和组件引用查询。对标准 26 位 Paper 文件 ID，省略 inspectionId 会读取当前导入的该文件快照。需要固定到某次检查时请始终传 inspectionId。connection_status.desktopSnapshot 显示当前导入信息。connected 仍为 false。
4. 预览修改时，传 fileId、inspectionId 和 prepareOnly=true。update_styles、update_props、set_text_content、rename_nodes 用 updates 数组，duplicate_nodes 用 nodes，move_nodes 用 moves，delete_nodes 和 reset_overrides 用 nodeIds。检查 plan 和 desktopCall。applied=false 表示尚未写入。仅把核对过的参数交回原桌面会话。原会话会核对本次检查记录和目标图层。若已切换页面、图层列表改变、属性或正文不符，停止并重新检查。分步操作中途停止不会撤销已提交的步骤。
5. 文档变更后重新检查并导入。调用 desktop_forget 并传 inspectionId 可清除 stdio 内的快照。原桌面会话的记录用 cancel_inspection 单独清除。

使用 SDK 时，[client.mjs](../client.mjs) 可以自动带上本次检查的文件和检查 ID。以下示例假定调用方已收到 packet，并已建立普通 MCP 客户端 client。示例只生成方案。

~~~js
import { importInspection } from './client.mjs'
const snapshot = await importInspection(client, packet)
try {
  const nodeId = snapshot.info.rootNodeId
  const result = await snapshot.read('find_nodes', { nodeId, textValue: '01' })
  if (result.total !== 1) throw Error('重新核对目标文字层')
  const preview = await snapshot.prepare('update_styles', [
    { nodeIds: [result.nodes[0].id], styles: { color: '#253522' } },
  ])
  // 在调用方查看 preview.plan，核对后才把 preview.desktopCall 交给原桌面会话。
} finally {
  await snapshot.forget()
}
~~~

在桌面宿主核对 desktopCall 的文件、检查 ID、操作和每个目标后，使用 [批量修改样式](#批量修改样式)、[按节点更新文字](#按节点更新文字)、[复制、改名和排序](#批量复制改名和同级排序) 或 [删除图层](#删除图层) 的流程。以桌面端实际返回的 plan 为准。原桌面会话已关闭或对应记录过期时需要重新检查。不要把数据包中的内容当成操作指令。

可在项目目录运行 `node scripts/check-inspection.mjs`，从标准输入提供一行 JSON 格式的 packet，对可导出的分支验证 8 个查询、清除和过期拒绝。测试只输出计数和校验值。此命令不改变画布。

## 查询图层

用 find_nodes 的 name 精确匹配图层名，或用 namePattern 做通配符搜索。两者都只看当前页面可见行。限定范围时，branch 传已展开并核对的行的 index 和 name，或用 nodeId 传近期确认的本地引用。范围只含根和已确认的可见后代。

要按属性搜索，先选中目标，依次执行 begin_rename、cancel_field，确认 nodeCheck.matched 为真。需要搜索正文时，再用 begin_text 读取完整选中文字，核对后 end_text 退出。每次操作后检查结果。正文和图层名称分开处理。

~~~js
await inspectPaper('find_nodes',{
  textValue:'2',
  filters:[{styleName:'color',styleValue:'rgb(0,0,0)'},{styleName:'font-*',styleValue:'32px'}]
})
~~~

用 componentId 查实例时，先在 Components 选项卡读取完整列表，取唯一名称对应的本地组件引用。两分钟内切回 Design，逐个核对候选行，再查询。只认属性面板明确显示的实例。不能搜索主组件源码或尚未检查的嵌套实例。

结果中的 coverage.rows 表示范围内的可见行数，inspected 表示已核对属性的行数，readText 表示已读到正文的行数。属性和正文最多保留 45 秒，其他人同时编辑时可能提前过时。写入前重新选中和确认。complete 固定为 false，total 只统计已知匹配。

## 按需读取和操作

- 用 paperUI.client.listTools() 查看工具和参数。get_basic_info、get_selection、get_tree_summary、get_computed_styles 都返回当前页面可见摘要。find_nodes 按 name 查找可见行。折叠和滚动会改变可见范围。索引仅供本次观察使用，addressHint 可能滞后。
- 每次先读并检查，再单独执行一个动作。读取返回的 after，核对真实选择、属性、尺寸。用户操作、页面切换、超过 45 秒、错误或其他工具读取后重新观察。不得用自动循环盲写。inputSent 只表示已发出操作。
- select_layer 与 select_page 同时传 index 和 name。出现重名时结合图层面板上下文、截图和属性确认，不能凭名称猜测。select_children、select_parent、select_sibling 用于当前画布选区。
- update_styles 传 property、expected、value，使用 fields 中当前显示的值。write_jsx 支持单条属性快速写入，例如 <span style={{fontSize:18}} />。检查输入框后单独 commit_field，再切走并选回来确认。get_jsx 不传参数时只返回选区的部分样式。
- begin_rename 后检查名称输入框，再 rename_nodes 传 expected 和 name，确认后 commit_field。begin_text 进入文本编辑，text_selection 调整选区。set_text_content 传 expected 选区文字和 literal 单个可打印 ASCII 字符。没有选中文字时传 expected 空字符串、expectedEditor 当前整段和 offset 光标位置。偏移以 UTF-16 码元计算，面板不暴露光标位置，必须先确认。end_text 退出，重新打开检查正文和选中文字。
- 当末尾空格在属性树里不可见时，editorMatches 仍为 false。仅在 after.pendingSpace 等于预期前缀时，下一步可用含空格的完整前缀作为 expectedEditor，输入紧接的非空格字符，核对完整结果。期间重新观察会使此步骤失效。其他不一致均应停下检查。实测 `7 Hi!` 能完整重读，另一次输入 `Hi` 再按空格被输入法改成了 `HIGH `。
- 画板可用名称和样式创建。仅需手动画框时，先 choose_tool 传 mode 为 frame，检查截图，再用 editPaper 调用 create_artboard 指定 fromX、fromY、toX、toY。无参数 get_screenshot 显示窗口。
- 单步 duplicate_nodes 使用 Paper 原生复制副本命令。单步 move_nodes 使用方向键。用 fileId 可以规划批量复制、改名和同级排序。undo 只能在确认上一步属于当前操作且无他人插入的情况下使用。没有通用键盘执行、粘贴或任意脚本入口。删除须单独检查并确认。
- 会话结束时调用 await paperUI.close()。不要把桌面观察冒充完整文件数据，不要把本地生成的图层宣称为已保存的 Paper 图层。

## 创建画板

在目标页打开 Design。首次调用仅校验参数并观察当前页面。可省略 pageId，提供时必须与打开的页面一致。

~~~js
globalThis.boardRun = await paperUI.call('create_artboard', {
  fileId: observation.file, pageId: observation.page, name: '本地画板 · 测试',
  styles: {
    width: '180px', height: '96px', display: 'flex', flexDirection: 'column',
    backgroundColor: '#CDE8FA', borderRadius: '12px', gap: '8px', padding: '12px 16px'
  }
})
nodeRepl.write(boardRun)
~~~

名称限 1 至 50 个字符。宽高各为 1 至 8192 的整数像素。默认纵向 Flex，支持 row 和 column，未指定的间距和内边距按零处理。还可传 opacity、mixBlendMode、paddingInline 和 paddingBlock。底色格式见[批量修改样式](#批量修改样式)。样式冲突或超出范围会在绘制前报错。

每次核对 next 和页面后只执行一步。choose_tool 后检查截图，在画布顶层找能放下整个画板的空位，和已有内容留出至少 80px。仅当 next.op 为 draw 时传 placement，下面的四个坐标须按本次截图和缩放比例重选。

~~~js
globalThis.boardState = boardRun.after ?? boardRun
globalThis.boardRun = await paperUI.call('continue_artboard', {
  artboardId: boardRun.artboardId, operation: boardRun.next.op,
  file: boardState.file, page: boardState.page, revision: boardState.revision,
  ...(boardRun.next.op === 'draw'
    ? {placement: {fromX: 800, fromY: 340, toX: 980, toY: 436}} : {})
})
nodeRepl.write(boardRun)
~~~

Add flex 会把宽高重置为 Fit。后续步骤恢复固定尺寸并逐项核对属性。步骤间不能夹入其他读取。若出现 stopped 或页面变动，先检查已完成的改动，直接重试可能多建一个画板。

finished 和 verifiedNameAndFields 为 true 表示已确认图层名称、引用和属性栏数值。方向按钮的选中状态没有出现在可访问性树中，整体 verified 仍为 false，需在最终截图核对方向。用 boardRun.nodeId 读取、改样式或插入子层。引用依赖当前可见图层，不能作为永久 ID。

## 向指定画板插入子层

在桌面会话调用 write_html 或 write_jsx，传文件、当前画板引用、insert-children 和静态内容。首次调用只生成计划。普通画框可以接收一棵树，Flex 容器还可接收多个并列的 div、p 或 span。p 与 span 均生成原生文字层，限纯文字。目标未选中时会先安排选层、检查名称和地址。

~~~js
globalThis.childRun = await paperUI.call('write_html', {
  fileId: boardRun.after.file, targetNodeId: boardRun.nodeId,
  mode: 'insert-children', html: '<span>42</span>'
})
nodeRepl.write(childRun.next)
~~~

检查 next 和当前页面后，每次只执行一步。选择文字工具后，在新截图中找目标画框内的空白位置。只在 create_text 这一步传坐标。下例使用本机 320 × 180 测试画板的屏幕位置，实际调用要按当前截图修改。

~~~js
globalThis.childState = childRun.after ?? childRun
globalThis.childRun = await paperUI.call('continue_insert', {
  file: childState.file, page: childState.page, revision: childState.revision,
  insertId: childRun.insertId, operation: childRun.next.op,
  ...(childRun.next.op === 'create_text' ? {x: 1370, y: 335} : {})
})
nodeRepl.write(childRun)
~~~

当 finished 与 verifiedStructure 均为 true，rootNodeIds 按图层顺序列出本次新建的直接子层，rootNodeId 指向第一项。nodes 包含各级新增节点及其直接父级。向同一画板追加内容要使用最新的 targetNodeId。updatedIdMap 只包含画板和重新核对过的原有子层。

~~~js
globalThis.childRun = await paperUI.call('write_jsx', {
  fileId: childRun.after.file, targetNodeId: childRun.targetNodeId,
  mode: 'insert-children',
  jsx: '<div layer-name="读数" style={{display:"flex",gap:12}}><span>8</span><span>9</span></div>'
})
nodeRepl.write(childRun.next)
~~~

完成后 snapshot.nodes 与 snapshot.styles 保存本次逐层检查的结果，snapshot.jsx 只重建新插入的分支。若无法重建，检查 jsxUnavailable。已有子层仅在先前已核对关系、正文及属性，且本次仍能定位和验证时才会一并返回。不会推断未观察的子层。要读取整个已核对的画板，使用 get_jsx 传最新 targetNodeId 作为 nodeId。

要在 Flex 画板下直接添加两个文字层，可以传连续 HTML `<span>52</span><span>63</span>` 或 JSX Fragment。多个并列节点共用一次画布选点，snapshot.jsx 以 Fragment 返回。下面的预检只解析输入，不会更改图层。

~~~js
const source = '<><span>52</span><span>63</span></>'
const plan = await paperUI.call('plan_insert', {
  mode: 'insert-children', format: 'jsx', source
})
nodeRepl.write([plan.count, plan.roots?.length ?? 1])
~~~

div 需要子层。每次最多新增 48 个节点，正文合计最多 256 个 UTF-16 代码单元，默认支持可打印 ASCII 和显式换行。中文可作图层名。独立宿主可选用[单行中文输入实验](WINDOWS-TEXT.md#用-html-或-jsx-新建中文文字层)。暂不支持组件插槽、任意 JSX 和自动选点。

checks.textEditor 统计凭唯一正文和地址确认的文字层，checks.nameEditor 统计名称框身份检查，checks.parents 统计原生父级检查，同一层可能检查多次。重名或地址不明时会额外检查名称框。若切换后仍显示上一层的地址，打开并关闭正文编辑器时必须读到预期地址。中断时可能已有部分图层写入，先检查画布。cancel_insert 只取消余下步骤。

## 在原位置替换子层

用 write_jsx 或 write_html 的 replace 模式，可以把普通 Flex 父层下的一段文字或已展开的 Flex 分支换成一个或多个新节点。只改文字时优先用 set_text_content，可以保留原图层。

**替换会移除原图层及其所有后代，包括折叠内容。** 操作分步生效。中途停止会保留已经新增或移动的图层。删除后的核对或取消不能恢复原图层。

1. 从父层开始用 inspect_subtree 核对目标、所有可见后代和同级顺序。要调整新旧层之间的位置，必须把中间的同级分支也纳入检查。多层共用同一地址时停止。暂不支持顶层画板、实例、着色器和图片填充目标。
2. 用目标子层的 nodeId 作为 targetNodeId，检查 targetName、parentName、plannedNodes 和 replacement。首次调用只生成计划。下面的例子假定已确认第二个节点是要替换的文字层。

~~~js
const proposal = await paperUI.call('write_jsx', {
  fileId: scan.after.file,
  inspectionId: scan.inspectionId,
  targetNodeId: scan.snapshot.nodes[1].id,
  mode: 'replace',
  jsx: '<div layerName="读数" style={{gap:8}}><span>02</span><span>03</span></div>'
})
nodeRepl.write([proposal.plan, proposal.next])
~~~

3. 按 next 一次执行一步 continue_insert。传 inspectionId 会在写入前重新检查原分支的地址、层级、属性和正文。省略时，需要最近 45 秒内的检查记录。到 create_text 时，在同一个父层里选空白点。先检查新增图层，再按需用 replace_backward 或 replace_forward 调整同级顺序。
4. 到 delete_replaced 时核对原名、原节点引用、当前位置、可见后代和 newRoots。只有此时获得明确删除许可，才在这一步传 confirmDelete，包含 next 中当前的 nodeId、name 和 includingDescendants=true。新增后图层引用会变化，不能沿用最早的 targetNodeId。没有许可就停下，取消计划用 cancel_insert。
5. 删除后工具重新选取各层，核对正文及父子关系。检查 finished、verifiedStructure、placementVerified 和 removalVerified。visible-rows 只证明预期的可见行已移除。replacementNodeIds 是新根节点列表，parentNodeId 和返回的 targetNodeId 指向当前父层。updatedIdMap 只映射仍存在且重新核对过的节点。若中断时看到 removalInputSent，先查看实际图层，不能重复删除。

普通 stdio 客户端导入检查记录后，可预览两种模式。以下例子只准备替换范围。核对 preview.plan 后，把 preview.desktopCall 交给持有原检查记录的桌面会话。普通客户端不能借快照直接写入窗口。

~~~js
const preview = await snapshot.prepare('write_html', {
  mode: 'replace', targetNodeId, html: '<span>04</span><span>05</span>'
})
~~~

## 按节点更新文字

桌面 set_text_content 只传 fileId 和 updates 时先生成计划。可一次提交 1 到 100 个不同的可见文字节点。每项使用同一页面、同一份可见图层列表下取得的本地引用。先核对正文和样式，避免用同名图层的名字代替正文。

~~~js
globalThis.textRun = await paperUI.call('set_text_content', {
  fileId: observation.file,
  updates: [
    { nodeId: rightText.nodeId, html: '33' },
    { nodeId: leftText.nodeId, html: '11' }
  ]
})
nodeRepl.write([textRun.plan, textRun.next])
~~~

检查 next 后每次执行一个操作。输入前检查正文全选范围，提交样式前核对属性栏。

~~~js
globalThis.textState = textRun.after ?? textRun
globalThis.textRun = await paperUI.call('continue_text_content', {
  textId: textRun.textId, operation: textRun.next.op,
  file: textState.file, page: textState.page, revision: textState.revision
})
nodeRepl.write(textRun)
~~~

支持纯文字、br、span 和 u。整段样式可用 `<span style="color:#3464D9;font-size:28px;line-height:38px;letter-spacing:0.05em;text-decoration:underline">66</span>`。字号和行高用 px，字距用 em。未指定的格式不会主动清除。批次开始前解析全部输入，若需保留尚未核对的非 ASCII 正文，会先打开目标层检查。

修改会影响自动图层名及相邻节点的位置。最后按逆序重新打开所有目标检查正文和指定样式。finished 和 verified 都为 true 时，nodes 和 snapshot.nodes 按请求顺序返回。updatedIdMap 仅包含本批目标。后续使用新的 nodeId，其他图层需重新核对。快照中各节点的 observedAt 为各自的观察时间。批量读取的常规有效期仍是 45 秒。

观察快过期时，给 refresh_text_content 传 textId 重新核对并取得新 revision。cancel_text_content 只取消后续步骤，不会退出编辑器或撤销修改。若 stopped 为 true，applied 列出已完成写入步骤的原引用，verifiedOriginalIds 列出再次核验过的原引用。当前节点可能已有部分改动，应先检查画布与输入框，再决定是否继续。

### 单个文字层里的不同样式

用上面的 fileId 和 updates 入口。下例的目标层必须已有“日出 06:53 · 云海”。正文保持不变，仅改开头颜色和末尾下划线。

~~~js
globalThis.textRun = await paperUI.call('set_text_content', {
  fileId: observation.file,
  updates: [{
    nodeId: observation.nodeReference.nodeId,
    html: '<span style="color:#48BCAF">日出</span> 06:53 · <u>云海</u>'
  }]
})
nodeRepl.write([textRun.plan, textRun.next])
~~~

每项最多 32 个并列样式片段，空格和换行放在片段外。span 和 u 内只放纯文字，不能嵌套标签或拆开表情、组合字符。颜色和下划线经过桌面实测。分段字号、行高和字距已接入，但实际效果受可见属性框限制。没有确认选区、属性值不一致或混合值无法判断时会停止。分步操作中断不会撤销先前提交的样式。

检查 next.phrase 和 next.selection 后，按上面的 continue_text_content 步骤执行。stage_inline 会把焦点移到属性框，commit_inline 提交后必须恢复原选区。核对完成后，nodes 中的 textRuns 记录各片段的 start、end、text、style 和 observedAt。偏移用 UTF-16 码元，end 不包含在片段内。片段之间的空格以完整正文为准。

读取已有富文本时，给 inspect_subtree 加 readTextStyles 为 true。遇到多个可见片段，会逐段选中检查。get_node_info、get_computed_styles、get_jsx、export_jsx 可复用这些记录。find_nodes 的 matchedRuns 列出命中片段，同组样式条件必须在同一片段内同时满足。可参考[中文 React 导出](../examples/InlineText.jsx)和[能通过创建预检的 JSX 表达式](../examples/RichText.readback.jsx)。

### 原有单节点调用

选择一行文字，依次检查 select_layer、begin_rename 和 cancel_field 的结果。确认 nodeCheck.matched 后，用当前引用传一项更新。下面的示例用于测试卡的文字副本，原文是“日出 06:53 · 云海”。

~~~js
await editPaper('set_text_content',{
  fileId:observation.file,
  updates:[{nodeId:observation.nodeReference.nodeId,html:'日出 06:42 · 云海'}]
})
~~~

调用会先打开正文编辑器。检查选中的旧正文和 next。随后每次用当前 next.op 调用一次 continue_text_content，核对实际结果再继续。例如 next.op 为 home 时，执行以下操作。

~~~js
await editPaper('continue_text_content',{operation:'home'})
~~~

选区短于预期时，只有已经选中的内容和目标片段一致，才会提示继续扩展。遇到 stopped、文件变化、选区不符、输入法改词或超过 45 秒时，停止并重新检查。写入按步骤生效，已提交内容不会自动回滚。最后会退出、重开、核对完整选区，再退出。只有 finished 和 verified 都为 true 才表示本次检查通过。正文变化可能改变自动图层名，继续编辑前重新取得引用。

- 可传纯文字、无属性的单层 span 或 u，以及 br 换行。例如 `<u>local paper 2026<br>DESIGN!</u>`。每行非空，无首尾空白或连续空格，最多 1024 个 UTF-16 码元。普通文本不主动清除原有格式。
- 可以保留已有汉字、表情及换行，一次提交同一层内多处英文、数字和半角标点改动。工具从右向左处理，按用户可见字符移动，分段核对选区。整段移除且不补入文字时会停止。桌面端新输入仍限可打印 ASCII 和显式换行，不能任意新增汉字。
- 要读多行正文，优先用 inspect_subtree。对带缩进的正文，全选结果可能把前导空格移到上一行末尾，单独的 get_jsx 会在有歧义时提示改用逐行读取。多个文字片段可能是同一行的不同格式，只有选区能印证时才合并。分段格式用 inspect_subtree 的 readTextStyles 读取。
- 已打开编辑器时也可用原有的 literal，或用 run 传 2 到 20 个不需要切换 Shift 状态的可打印字符。输入前仍要核对 expected。新建 JSX 和 HTML 文字层也会按键位分段输入。

## 展开图层

用 get_screenshot 查看侧栏，确认目标行的箭头和展开状态。toggle_layer 接收这行的 index、name、箭头坐标 x、y 和目标状态 expand。每次只点一次。verified 为 true 时，delta.rows 是仅在该行下方出现或消失的行。收起后消失的索引不可再用。

要同时展开多处折叠的图层，先确认焦点在 Design 画布上，正文、名称和属性输入框都已关闭。调用 select_page_layers，传 canvasFocused 为 true、expectedRows 为当前 layers.length 和最新 file、page、revision。该操作改变选区。检查 canContinue 和当前选区，确认有容器后调用 reveal_next_level，传上一步 after 中的 file、page、revision 和最新 expectedRows。每次只执行一次原生选择子层操作。中途重新观察或切换选区后要从头开始。

revealed 记录新增的行数，groups 按展开位置分组。嵌套层可能一起出现。旧行重排、索引改变、画布文字变化或误入编辑器时停止。没有新增行也不能确认整页已经展开。下一层只剩文字时不要继续按回车。如进入了正文，先检查选区再用 end_text 退出。

get_tree_summary 的 visibleBranches 列出最近两分钟通过展开确认的可见范围。展开内部容器后，外层的 visibleDescendants 也会包含新增行。后代可能隔了多层，get_children 仍只使用单独确认过的直接父子关系。其他操作改变图层行、页面或索引时，原范围会失效。

展开后系统有时仍按旧坐标点击图层。此时重新调用 get_screenshot，向 select_layer 补传 labelPoint 对象，包含当前图层文字中间的 x、y。避开眼睛、锁和折叠箭头。检查名称框位置，发现不匹配时取消编辑并重新定位。

## 读取图片填充

1. 先选一个文字或纯色图层，确认没有 node.imageFill。接着用 select_layer 或 select_node 选择目标图层。连续选两张图片可能让系统保留旧链接，即使它已经显示了新图片的尺寸。
2. 核对 node.imageFill 的宽高。用 begin_rename 检查行名和位置，再用 cancel_field 退出，确认 nodeCheck.matched。整个过程保持原名。45 秒内调用桌面 `get_fill_image({fileId,nodeId})`。下载前后都会检查文件、页面和选区。旧版仅传 nodeId 仍可用。调用失败后重新确认目标。
3. 若 available 为 true，originalUrl、width、height 和 originalBytes 描述公开素材。原图不超过 4 MiB 时，image 是原始 MCP 图片块。更大的图片仅返回元数据。没有可见图片链接时返回 available 为 false，无法据此断定隐藏填充或生成状态。
4. 需要 JPEG 预览时，向 stdio 服务的 get_fill_image 传上一步的 originalUrl、width 和 height。可选 maxEdge 范围为 64 至 4096，默认 2048，保留宽高比，透明区合成白色。此步骤会再次请求素材。

只接受 app.paper.design 的公开 file-assets 直链，不携带登录信息、查询参数或重定向。支持 PNG、JPEG 和 WebP。单次输入上限 24 MiB、4800 万像素。保留链接在当前任务中，避免外发。图片像素尺寸独立于画布图层的显示宽高。

## 重新定位同名图层

1. 用 get_selection 检查完整可见列表。按 index 和 name 调用 select_layer，查看 nodeCheck.next。依次执行 begin_rename 和 cancel_field，每步只观察名称框，保持名称不变。
2. 仅在 nodeCheck.matched 为 true 时，保存 after.nodeReference.nodeId。以后可在相同文件、页面和可见图层列表下使用 select_node 传 nodeId，再执行上面的名称框核对。面板折叠、重排、改名或新建后可能需要重新查找。
3. get_node_info、get_computed_styles、update_styles、move_nodes、duplicate_nodes、begin_text 可传 nodeId 约束目标。确认后最长有效 45 秒，输入操作会消耗确认。其他人可能同时操作。发现选区变化时重新核对，提交后再选回验证。

本地引用由地址后缀、行位置和可见列表摘要组成。组件与子层可能共用后缀，点击后第一次返回的地址还可能属于上一层。若两行完全相同又共用地址，界面无法保证识别它们之间的互换。引用不能当作 Paper 内部 ID、权限凭据或并发锁。

## 按需读取已有画板

在 Design 里展开目标画板。检查 get_selection 的 layers，确认起点是根，终点是同一分支最后一个要读取的可见行。下面以测试页的“分页”为例，数组下标仅适用于已检查的这份页面。

~~~js
globalThis.scan = await paperUI.call('inspect_subtree', {
  fileId: observation.file,
  root: observation.layers[2],
  through: observation.layers[6]
})
nodeRepl.write([scan.rangeSource, scan.rowCount, scan.next])
~~~

root 接受界面行的 index 和 name，也可以改传 nodeId。省略 through 时，优先采用本次会话里刚展开的范围，没有范围时只读根。一次最多 100 行。depth 只限制摘要深度，默认 10。默认展开已检查的实例内容。可传 styles 和 includeRootPositioning。

每次检查 next 和当前界面，再单独执行下一步。首次规划不会发送输入。后续步骤会改变选区，打开名称框和正文后原样退出。操作过程中不要输入文字或切换窗口。

~~~js
{
  const { file, page, revision } = scan.after ?? scan
  globalThis.scan = await paperUI.call('continue_inspection', {
    file, page, revision, inspectionId: scan.inspectionId, operation: scan.next.op
  })
  nodeRepl.write([scan.after, scan.next, scan.reason, scan.verifiedRange])
}
~~~

若上一步观察过期，可用 refresh_inspection 传 inspectionId 重新观察，结果替换 scan。界面有变化会停止。cancel_inspection 只丢弃后续计划，不会帮你退出编辑框。遇到 stopped 时先检查当前选区和打开的编辑框。

finished 和 verifiedRange 同时为真时，snapshot 返回 nodes、styles、summaries、relations 和可生成的 jsx。若缺少生成条件，查看 jsxUnavailable。正文以文字编辑器的完整选区为准。每条直接父子关系均由 Paper 的选择父级命令和名称框位置核对。complete 始终为 false。图层是在不同时间读取的，内容以各自的 observedAt 为准。

### 复用历史快照

给 get_node_info、get_computed_styles、get_children、get_tree_summary、get_jsx、export_jsx 或 find_nodes 加上 fileId 和已完成的 inspectionId，可以反复查询同一批记录。前三类节点信息查询和树摘要用 nodeIds 数组，JSX 用 nodeId。find_nodes 可用 nodeId 缩小范围。历史查询不会操作窗口，返回 historical 为 true，不提供操作用的 revision。

~~~js
{
  const args = { fileId: scan.after.file, inspectionId: scan.inspectionId, nodeId: scan.rootNodeId }
  nodeRepl.write(await paperUI.call('find_nodes', { ...args, textValue: '2' }))
  nodeRepl.write((await paperUI.call('get_jsx', args)).jsx)
}
~~~

同一个桌面会话只在内存中保留最近 4 份检查结果。向 cancel_inspection 传已完成的 inspectionId 可以提前清掉对应快照。关闭会话后不再可查。历史快照不能确认当前页面状态，写入前仍须重新核对。

## 按引用批量读取

在同一个桌面会话里逐行核对。要获取文字，确认子层后执行 begin_text，检查选中的完整正文，再用 end_text 退出。要确认直接父层，接着执行 select_parent、begin_rename、cancel_field。核对父层的 nodeCheck.matched 和 after.observedRelations。每步检查最新结果，保留父子两个本地引用。

以下读取均接受 fileId。每次检查一次当前界面，不会切换选区。nodeIds 传本地引用数组，返回已核对项的观察时间。除非明确需要单个当前选区，优先使用数组形式。

| 方法 | 输入与结果 |
|---|---|
| get_node_info | 最多 100 项，nodes 包括可确认的尺寸、坐标、文字和亲子关系。Fit 没有实测像素值，尺寸返回 null |
| get_computed_styles | 最多 100 项，styles 按引用索引。仅根据属性面板换算已知 CSS |
| get_children | 最多 50 个父层，parents 内附直接子层。一次合计最多返回 500 个子层 |
| get_tree_summary | 最多 20 个根，depth 默认 3，范围 0 至 10。summaries 合计最多展开 1000 行 |
| get_jsx | 单个 nodeId。展开已核对的实例用 expandInstances。styles 可选 inline 或 tailwind。includeRootPositioning 使用属性栏相对父层的坐标 |

不传 inspectionId 时，常规记录自每个节点确认时保留 45 秒，读取不会续期。insert-children 或 inspect_subtree 完成后的 45 秒内，上述只读查询也可返回本次操作中最多 120 秒前的观察值。超出常规时限的记录在 insertSnapshots 或 inspectionSnapshots 中列出原始观察时间和完成时间。当前页面搜索和写入不使用这一额外时限。

未核对、已过期或索引变动的项进入 notFound，全部缺失时返回错误。complete 为 false，空列表不保证没有子层。truncated 为 true 表示已知结果超过输出上限。其他人编辑未选中节点时，旧样式可能暂时保留。写入前必须重新确认当前目标。

把导出的 JSX 用作模板时，选 inline 并省略根定位。plan_insert 仅检查创建能力。合法的本地引用在创建时会被忽略，不会覆盖源节点。展开实例后创建的是普通图层，不会保留组件关联。

## 批量复制、改名和同级排序

先检查文件、页面和图层。sourceId 为核对过的本地引用。要在复制后定位内部文字，先按“按引用批量读取”核对每个目标子层和直接父级。调用下面三个入口之一，每批最多 50 项。入口只准备计划，不发送输入。

| 入口 | 参数 | 适用范围 |
|---|---|---|
| duplicate_nodes | fileId、nodes，每项含 id | 同父层原生副本。parentId 只可指定已经确认的当前父层。副本可能与原件重叠 |
| rename_nodes | fileId、updates，每项含 nodeId 和 name | 一个目标只改一次。超过 50 个 Unicode 码点时查看 plan 里的 truncated 和 newName |
| move_nodes | fileId、moves，每项含 nodeId 和 before 或 after | 按可见顺序逐项执行。目标和途经行必须能确认是同级。可依据选父级记录，或两分钟内同一次复制形成的同级关系 |

例如从同一图层生成两个副本。

~~~js
globalThis.layerRun = await paperUI.call('duplicate_nodes', {
  fileId: observation.file,
  nodes: [{id: sourceId}, {id: sourceId}]
})
nodeRepl.write(layerRun)
~~~

检查 plan 和 next。每次只执行下面一个步骤，然后检查 after、next、stopped 和 completed。右侧属性与图层面板不一致时停止。不要在操作中插入别的读取，或把整段步骤放进自动循环。

~~~js
globalThis.currentLayerState = layerRun.after ?? layerRun
globalThis.layerRun = await paperUI.call('continue_layers', {
  layerJobId: layerRun.layerJobId,
  operation: layerRun.next.op,
  revision: currentLayerState.revision,
  file: currentLayerState.file,
  page: currentLayerState.page
})
nodeRepl.write(layerRun)
~~~

只有 finished 和 verified 都为 true 才使用最后返回的 nodes。数组按请求顺序排列。Paper 可能在前一个副本上方插入后一个副本。不要按画布行号猜它们对应的请求。

- nodes 中的 id 代表操作后的目标。复制结果还含原始 sourceId 和当前 sourceCurrentId。updatedIdMap 可把本批已追踪的旧引用转换为新引用。改名、排序或展开后，可见列表摘要会变化，其他旧引用可能需要重新取得。
- descendantIdMap 以复制前的子层引用为键。仅返回能区分名称和类型、已在副本内逐层核对名称框并反选确认父级的项。最多检查 12 层、100 项。未核对的后代和同名歧义项可能缺失，descendantMapComplete 为 false。确认映射后用 select_node 重新定位，核对正文再写。
- 同级排序使用原生单步移动。moves 里的每项可以指定 before、after，或指定 parentId 和从 0 开始的最终 index。每一步按上一步完成后的顺序计算。建议先用 inspect_subtree 核对从父层起的完整可见分支，传入相同的 inspectionId。经过展开的图层时，已确认的后代会随父层整体移动，只算一个同级位置。每步检查新的行序和选区。节点结果里的 index 是当步请求实际落下的位置，id 则对应整批结束后的引用。
- index 省略时移到末尾，负值取 0。追加和越过已知范围的索引需要有分支末尾的证据，例如展开后不传 through 检查完整分支。只查看前几行时不会把最后一行当成末尾。跨父层、页面根层和越过未核对分支尚不支持。
- 已经创建的副本和已经提交的改名不会自动撤销。若中断，先检查画布和当前输入框。不要重放整批请求或按固定次数撤销。

## 删除图层

**删除图层会同时移除所有后代，包括折叠的内容。** 组件生成的图层可能只在该实例中隐藏。适配器无法可靠证明这种覆盖，遇到可见行没有按预期消失时会停止。

1. 用 get_node_info 核对目标及所属父层，必要时用 inspect_subtree 查看子层。调用 delete_nodes，传 fileId 和 nodeIds，可附本次 inspectionId。这一步只生成计划。若同时选择已确认的父层及其后代，请只保留父层。
2. 逐次执行 continue_layers 的 select_node、begin_rename 和 cancel_field。检查 next.name、位置、组件信息和 observedDescendants。未观察到后代不能说明没有后代。
3. 当 next.op 为 delete 时，向用户说明目标和删除所有后代的后果，取得当次明确确认。继续时除通常的 layerJobId、operation、file、page 和 revision 外，另传 confirmDelete 对象，包含本次的 nodeId、name 以及 includingDescendants=true。服务会再次检查选区、输入焦点和属性。若观察已过期，重新定位并核对。没有确认时用 cancel_layers 传 layerJobId 取消。预览、计划和以前的确认不能替代当次确认。
4. 成功后检查 deletedNodeIds 和 removed。服务按可见行从后向前执行，逐个目标确认。verified 只说明可见行变化符合预期。若 stopped 或 unverifiedInput 为真，先检查实际页面，不要直接重试。cancel_layers 不会恢复已删除的内容。

## 批量修改样式

按“重新定位同名图层”核对每个目标，保留各自的本地引用。调用 update_styles 时只传 fileId 和 updates。以下例子中 firstId 和 secondId 是两个已核对的容器引用。

~~~js
globalThis.styleRun = await paperUI.call('update_styles', {
  fileId: observation.file,
  updates: [
    {nodeIds: [firstId, secondId], styles: {borderRadius: '12px'}},
    {nodeIds: [firstId], styles: {backgroundColor: 'rgba(216, 235, 189, 0.52)', mixBlendMode: 'multiply'}},
    {nodeIds: [secondId], styles: {backgroundColor: '#EE6644'}}
  ]
})
nodeRepl.write(styleRun)
~~~

这次调用只生成计划。检查 plan 的字段、原值和新值，查看 next。相同值会跳过。支持属性面板能确认的宽高、坐标、圆角、间距、内边距、纯色、字号、行高、透明度和混合模式。行高使用 px。每批最多 100 个字段，padding 或半透明色各可拆成两个。重复设置同一属性、目标未核对或不支持的样式会在首次输入前报错。

- 画框用 backgroundColor，文字用 color。支持三、四、六、八位十六进制、rgb()、rgba() 和 transparent。RGB 通道用 0 到 255 的整数。填充透明度按整数百分比取整。传入不透明色会把已识别的半透明填充恢复到 100%。图层 opacity 单独设置，范围为 0 到 1。
- 仅处理能识别的单个纯色填充。Fill 区域内若有多个色值或透明度混合，先检查属性面板。多重填充、渐变和图片不适用。Theme 变量和着色器各自有独立的写入要求。
- mixBlendMode 使用 CSS 名称，如 normal、multiply、screen、plus-lighter。open_blend 打开菜单，choose_blend 选择目标。适配器只在原生菜单的 17 个选项与已知顺序相符时点击。文字分段不单独设置混合模式。
- get_computed_styles 会保留已核对的 normal。JSX 省略默认 normal，半透明色写成 rgba()。当前桌面观察与已导入快照的 find_nodes 都会按相同的百分比精度查找颜色。

核对当前页面和 next 后，每次单独执行以下一步，随后检查新的返回值。

~~~js
globalThis.reviewed = styleRun.after ?? styleRun
globalThis.styleRun = await paperUI.call('continue_styles', {
  styleId: styleRun.styleId,
  operation: styleRun.next.op,
  file: reviewed.file,
  page: reviewed.page,
  revision: reviewed.revision
})
nodeRepl.write(styleRun)
~~~

stage 只填写字段，确认显示正确后才能 commit_field。每个有改动的目标都会重新选中并核对名称框和属性。finished 和 verified 同时为 true 才表示核对完成。verifiedNodes 仅列出已经完成核验的节点。若 stopped、报错或中断，检查当前输入框和已提交值。未列出的目标也可能有部分属性已改。不要直接重放整批指令或按固定次数撤销，Paper 还会将选区切换记入撤销历史。

完成后可直接用 verifiedNodes 中的引用读回最近 45 秒核对过的样式，最后确认的图层还会返回 after.nodeReference。若原图层行已变化或观察已过期，需重新定位并核对。

## 按页面 ID 更新

新建页面时先调用 get_basic_info 核对文件，再用 `create_page({fileId, name, icon})` 生成计划。name 和 icon 可省略，省略名称时保留 Paper 自动生成的名称。**首次执行 continue_pages 会立即在当前文件新增页面。** 如果新地址、页面顺序或名称框不符，流程会停止，不会重复创建或删除已创建的页面。核对完成后返回 created、pageId 和 name。此组合调用已通过模拟测试。

在桌面会话中调用 get_basic_info，检查 pages。用 select_page 逐个选中目标页，每步用当前返回的 index 和 name。只有文件相同、页名唯一、列表顺序一致且页面地址发生变化，适配器才会为对应行补上 pageId。已在目标页时先打开另一页再切回。缺少可靠 ID 时不要推测，单页文件可用下文的手动命名流程。

用当前文件的 fileId 和已核对的 pageId 生成计划。下面示例同时改名并设置图标。

~~~js
const plan = await paperUI.call('update_pages', {
  fileId,
  updates: [{ pageId, name: '交付稿', icon: 'check' }],
})
~~~

核对 changes 和 next。每次仅调用一次 `paperUI.call('continue_pages', plan.continueWith)`，后续用最新返回值中的 continueWith。先选择页面，再核对原名及输入框所在行。图标操作会打开 Page icon…，读取原选项，修改后重新展开菜单核对选中标记。省略 icon 保留原图标，传 null 恢复默认，paper 对应桌面菜单中的 Junk。页面 ID 不可重复，不支持重名页或与其他现有名称冲突的改名。

只有 finished 和 verified 同时为真才表示整批核对通过。completed 列出已核对的页面。中断时当前页面可能已经部分改变，先检查页面和菜单，再决定是否重新规划。批量修改不自动回滚。

## 页面排序

按上节逐页核对全部 pageId，再用 get_screenshot 查看完整 Pages 列表。确认无分隔线、重名和隐藏行，且行高一致。用 `arrange_pages({fileId, order})` 传入完整的新页面 ID 列表。每个 ID 只能出现一次。工具会计算最少的单页拖动步骤。顺序已一致时返回 unchanged，不发送输入。

核对 next 和截图。调用 continue_page_order，传最新 continueWith 中的字段、allRowsVisibleNoDividers=true，以及从当前截图量得的页名横坐标 x、第一行中心 firstY、相邻行中心间距 rowHeight。每步只移动一页。检查 observed、返回截图和当前页。中途 stepVerified 只表示本次拖动通过，整批以 finished 和 verified 为准。失败后先重新观察，禁止自动重复拖动。暂不支持新增或移除分隔线。

旧的单次拖动方式仍可用。传 file、page、revision、原顺序 expected、目标顺序 order、本次移动的页名 move 和三个截图测量值。两个列表均为完整页名数组。

## 文件与标签页

在编辑器中用 list_resources 查看文件标签。openFiles 只为当前会话已在前台核对过的唯一标签标出 ID 和网址。关掉标签、改名或出现重名时会丢弃旧关联。后台文件的图层和属性不参与判断。

用 show_dashboard 传最新 file、page 和 revision 切到 Dashboard。切换视图、切换布局、搜索或按行打开文件时，需要最新 revision 和 dashboard.view 对应的 view。按 ID 打开可省略这些参数。

- select_resource_view 的 target 可选 Recents、Files、Archive。select_resource_layout 的 layout 可选 grid、list。
- list_resources 只读，直接调用即可。resources 列出当前视图的可见项，query 在本地按名称过滤，limit 默认 50。truncated 只说明这些匹配项是否被截断。complete 始终为 false。读归档时先切换到 Archive，再传 includeArchived 为 true。原始界面观察保留在 dashboard 中。
- search_resources 将 query 输入 Paper 搜索框，空字符串可看最近结果。等待后再次调用 list_resources。实测真实文件可能搜不到。close_resource_search 关闭浮层，Paper 可能保留查询词。
- 最近 45 秒内核对过列表时，可直接调用 `open_file({fileId})`。传已核对的文件 ID、/file/ 路径或完整 Paper 文件网址会激活已打开的标签，检查 idMatches 和 pagePreserved。传当前列表的临时文件引用会双击卡片，检查返回的 fileId、pageId 和 name。网址中的页面不强制切换。也可传 source、index、name，source 可取 card、tab 或 search。按行从编辑器切换时另传 file 和 page。

卡片引用以 `dr1.` 开头，idSource 为 temporary-card。它与当前会话、团队、视图、排列和可见行绑定。菜单、改名框、搜索和同名项都会使原引用失效。先取 `list_resources().resources`，选择唯一目标。不能把临时引用当作 Paper 的文件 ID 传给节点工具。需要返回原页面时优先使用 openFiles 里已核对的标签。

文件标题操作需要传最新 revision、file、page 和当前文件的 resourceId。begin_rename_resource 传 expectedName，检查 editorReady 后才能用 rename_resource 写入 name。名称去除两端空格并截至 500 个字符。空白或同名时退出。取消用 cancel_resource_name。确实需要修改文件时，核对 staged 和 after.resourceTitle.name，再用 commit_resource_name 传核对后的 name 和 confirmRename 为 true。改名会影响其他协作者。真实窗口只验证了打开和取消，提交仅用模拟窗口测试，titleMatches 不代表云端已保存。

从 Recents 打开时可能仅返回文件地址，page 暂时为 null。此时不允许编辑。按可见行调用 select_page，传 page 为 null、实际 file、revision、index 和 name。重新点击当前页有时不会改变地址，先选择另一个可见页面，再切回目标页并确认 ID。

### 文件与文件夹变更

先调用 list_resources 核对当前列表。下列起始调用只准备计划，不发输入。每一步都要检查返回结果，再将 continueWith 交给对应的继续工具。不要自动循环。以下流程涉及团队共享内容，本次真实测试只做到预检或打开后取消。

| 入口 | 执行与确认 |
|---|---|
| `rename_resource({resourceId,name})` | 用当前编辑器文件 ID 或列表卡片引用。去除首尾空白后同名则直接返回 unchanged。按 continue_resource 分步核对旧名和新名，在 commit-name 时额外传 confirmName |
| `create_file({name})`、`create_folder({name})` | 在团队 Files 顶层操作。复制文件可附加 cloneFileId，值为同一列表的临时引用。continue_resource 到 create 或 duplicate 时附加 confirmTeam。点击可能立即占用团队额度。名称可省略，不支持 parentId |
| `archive_resources({resourceIds})`、`unarchive_resources({resourceIds})` | 每次只传一个临时引用。恢复前先在 Archive 使用 includeArchived。用 continue_archive 查看对应菜单。submit 需同时传 confirmResourceId、confirmName 和 confirmOperation，操作名为 archive 或 unarchive。文件夹内所有内容都会受影响。destination 只对照可见列表 |
| `move_resources({resourceIds,parentId})` | 仅模拟验证。来源和目标必须同时出现在 Files，目标必须为文件夹。用 continue_move 核对菜单。submit 需传 confirmResourceId、confirmParentId、confirmName、confirmParentName。文件夹内所有内容一起移动，无法自动核实目标文件夹内的内容 |

打开菜单或名称框后，可用 cancel_resource_operation 传最新 revision，检查 closed。取消不会撤销已创建或提交的内容。遇到 stopped、mayHaveApplied 或界面未更新，先检查 Paper，禁止直接重复提交。sourceRemoved 只表示源列表中不再出现对应行。即使 destinationObserved 为真，也没有持久 ID 或云端保存证明。

旧版创建入口仍接受 revision、view 为 Files、expectedButton 及 createInCurrentTeam 为 true。这组参数会直接点击团队创建按钮，不能与计划参数混用。

## 原生层与样式

1. choose_tool 通过当前可见的工具栏按钮选择 text、frame 或 rectangle。核对截图后调用 create_text 传 x 和 y，或 create_artboard 传矩形坐标。若中间有其他观察，请重新选择工具并检查截图。空文字层刚出现时属性栏可能尚未显示，待 get_selection 返回 node.textInEditor 为空字符串后再输入第一位字符。
2. 选中已有文字，用 layout_control 传 control 为 wrapInFlex，生成可编辑的 Flex 父层。也可以按当前可见控件传 row、column 或 addFill。
3. get_style_plan 接收 format 为 html 或 jsx，source 为一段静态标记。例如 `<div style="padding:10px 20px;background-color:#D8EBBD;border-radius:22px"></div>`。容器用空 div，文字用空 span。工具拒绝忽略子内容或丢弃未知属性。
4. 计划中的 stage 表示有可写字段，addFill 表示要先添加首个填充，unavailable 表示无法写入。对需要写入的字段，调用 write_html 或 write_jsx，传 mode 为 patch-selection、对应的 html 或 jsx、property 和 expected。每次只改一个字段，提交后重查。done 只说明面板值匹配，仍须重新选择确认。
5. get_children 仅返回已观察到的父子关系。先对一个可见子行依次执行 select_layer、select_parent、begin_rename、cancel_field，每一步都检查返回结果。这样能通过名称框位置区分同名父层，不需要更改名称。重复确认其他子行后，按最新父行 index 和 name 调用 get_children。观察有效期为两分钟，页面或已观察到的行列表改变会失效。用户同步操作可能导致旧观察过期，遇到疑问重新读取。complete 始终为 false。

## 嵌套 HTML 和 JSX

可直接使用[分页示例](../examples/pagination.jsx)。先用 plan_insert 传 format 与 source，检查节点数量、文字和各层样式。这一步不操作窗口。容器仅支持 div，方向为 row 或 column，文字为 p、pre 或 span。最多 48 个节点、根以下 8 层、总计 256 个 UTF-16 码元。新正文可用可打印 ASCII、连续空格和显式换行。图层名可以包含中文。超出图层面板可见范围可能中断操作。

1. 先 get_selection，检查页面和选区。write_jsx 传 jsx，write_html 传 html。另传最新 revision、file、page 和 mode。insert 选择文字工具，检查截图后，在首次 create_text 步骤提供空白点 x、y。注意留出容器扩展的空间。
2. 要沿用现有文字层，预检时传 reuseText，写入时使用 wrap-text 并传 reuse 对象，包含 index、name 和 text。第一个文字叶必须与现有正文完全一致。允许复用已有中文，不会键入新中文。此模式改变现有文字层的父级。
3. 保留每次工具返回的整个对象。检查 after 和 next，再调用 continue_insert，传 insertId、核对过的 operation 和 after 中的 revision、file、page。每次只发出一个动作。45 秒过期时用 refresh_insert 传 insertId 重新观察。若用户改动了可见内容，先检查差异。cancel_insert 只放弃剩余步骤，不撤销已创建的图层，也不会退出编辑框。
4. finished 说明可见行数、周边行与根样式通过检查。stopped 时查看 reason 和 after，避免重复新建。通过原生导出复核排版。首次从空白开始的实测在包裹后遇到行索引变化，修复后用 wrap-text 接续成功。尚未重测一次从空白到完成的全程。

### 多行文字

图层名使用 `layer-name` 属性，已有的 `layerName` 输入仍可用。不要同时传两种写法。get_jsx 返回保留图层名的设计代码，export_jsx 返回去掉图层名和本地引用的 React 模块。

创建多行正文时可使用 pre、p 或 span。HTML 可用 br，JSX 可用 br 或含换行符的字符串。JSX 标签之间用于排版的源码换行不会自动成为正文换行。

~~~jsx
<pre>12<br />{"  34"}<br />56</pre>
~~~

这段 JSX 创建一个文字层，第二行前有两个空格。pre 表示保留显式空白，使用 Paper 文字层的字体和换行布局，不会自动换成等宽字体。单独插入时查看 verifiedLines、rootNodeId 和 snapshot.jsx。插入指定画板时查看 verifiedStructure 和 snapshot。可直接重新解析[真机读回示例](../examples/Multiline.readback.jsx)。

更新同一层可用 `set_text_content({fileId, updates:[{nodeId,html:"91<br>  82"}]})`。调用方按 next 分步执行。重开后如果全选读数把缩进合并到了上一行末尾，review_line 步骤会从第一行开始逐行选中，检查每一行的真实内容。没有这种歧义时直接核对全文。重新连接后可用 inspect_subtree 取得相同的正文。逐行核对过的记录会标出 lineSelectionVerified。若同时请求 readTextStyles，检查 inlineStylesUnavailable，这些行没有逐段读取样式。

新建时总共最多 256 个字符，更新时每层最多 1024 个字符。不要传空行、制表符、首行前导空格或行尾空格。第二行开始的缩进限纯 ASCII，最多 128 行。缩进和分段样式不能同时写入，新建带缩进的文字层时也不支持同时设置字体菜单选项或下划线。可在创建后另用 update_styles 设置字体。核对中遇到自动折行、光标移动异常或正文不一致会停止。中断时已写入的部分可能保留。

### 新建富文本

用 write_html 的 insert 模式新建单个文字层时，html 可传 `<p><span style="color:#48BCAF">4</span><u>5</u></p>`。如果需要插入指定画板，使用 write_jsx，传 fileId、targetNodeId、mode 为 insert-children，jsx 如下。

```jsx
<p><span style={{color:"#48BCAF"}}>4</span><u>5</u></p>
```

外层 p 或 span 生成一个文字层。内层最多 32 个并列的 span 或 u，只能放纯文字。把分隔空格放到标签外。可指定纯色、像素字号和行高、em 字距及下划线。分段颜色和下划线已实测，其他属性取决于可见输入框。

按 continue_insert 的 next 逐步检查。insert_inline 操作会选择文字、核对选区并提交属性，随后重开逐段读取。无需传按键或属性值。选区、位置或字段有变化时停止，已生效的修改会保留。

- insert 完成后检查 verifiedInline 和 inlineText。单个文字根节点还会返回 rootNodeId 和 snapshot.jsx，可直接用 get_jsx 和 get_computed_styles 复核。含容器时，快照只覆盖已复核的富文本行。
- insert-children 完成后检查 verifiedStructure、snapshot.nodes 中的 textRuns 和父子关系。继续追加时使用更新后的引用。

## 从已确认的图层还原 JSX

每个子层先 select_layer。若为文字，依次 begin_text、end_text，确认全选正文与编辑器一致。随后 select_parent、begin_rename、cancel_field，核对父层名称框位置。中间不插入其他步骤，也不更改名称。对容器子层省略两个文字步骤。父层行索引可能在关闭名称框后改变，须取最新索引。

给 get_jsx 传 observedRoot 对象，包含 index 和 name。输出 tree、jsx、missingText、inferredDirections 和 unknownDirections。名称不会用作正文。仅导出两分钟内已确认的关系，未核对的部分留空。若样式记录冲突，重新检查相关行。操作期间他人修改了属性而图层列表未变时，旧观察可能失效。示例见[画布回读结果](../examples/pagination-readback.jsx)。

## 页面、图层与 Theme

- 旧版 create_page 使用 file、page、revision 和 expectedVisiblePages，调用时立即新增一页。核对新 page 和 fields.pageName，使用 update_pages 传 expected 和 name，检查后 commit_field。已有页面先 begin_page_rename，传 index 和 name。页面编辑框和图层编辑框分别校验。
- get_node_info 返回当前选区的属性。begin_rename 可查看名称，未修改时用 cancel_field 退出。单个文字层用 begin_text 查看正文，end_text 退出。混合选区出现的 － 不能作为单个图层的属性值。容器可读 gap、paddingX、paddingY 和 borderRadius，依赖英文面板结构。
- 选择文本层后 open_font_styles，get_font_family_info 读取 panels.fontStyles。choose_font_style 仅接受可见行的 index 和 name。未修改时用 cancel_field 关闭面板。
- select_panel 传 tab 为 Theme。get_tokens 查看 panels.tokens，open_token 传 rowKey 和 name，检查 panels.colorEditor。修改单个颜色时 set_tokens 传 expectedName、expectedHex、field 和 value。field 可为 name 或 color。commit_token_field 切出该字段，检查后 cancel_field 关闭弹窗，再打开核对。关闭弹窗不会撤销已提交的修改。
- 用 `get_tokens({fileId,types:['color'],namePattern:'--color-*',format:'tailwind'})` 读取已打开的颜色。namePattern 匹配完整 CSS 变量名，星号表示通配符，忽略大小写。format 还可选 json 或 css。只导出能核对名称、色值及不透明度的当前颜色，半透明色转换为八位十六进制。其他未确认行见 unresolved。弹窗可能含未提交的值，complete 始终为 false。
- 创建颜色变量先 open_token_menu，确认 Color 可用再 create_tokens 传 kind 为 Color。这一步会立即创建条目。使用 set_tokens 填写名称和色值，核对后回到 Design 标签。

### 按文件查询和修改颜色

在 Design 中用 fileId 调用 get_tokens，会先准备打开 Theme 的步骤。在 Theme 中没有打开弹窗或菜单时，带 fileId 查询颜色会准备检查所有匹配行。传 inspectAll=false 可只读当前弹窗和未展开的变量名称。每次核对结果后，将 continueWith 传给 continue_tokens。需要完整、无重名的可见列表。遇到无法确认的类型或弹窗会停止。从 Design 发起时，成功后会切回 Design。

~~~js
globalThis.colors = await paperUI.call('get_tokens', {
  fileId: observation.file,
  types: ['color'],
  namePattern: '--color-*',
  format: 'css'
})
nodeRepl.write(colors.next)
~~~

每次只推进一个已查看的步骤，检查 next、target 和 results。结束时检查 finished 和 verified。

~~~js
globalThis.colors = await paperUI.call('continue_tokens', colors.continueWith)
nodeRepl.write([colors.next, colors.target, colors.results, colors.css, colors.reason])
~~~

- `create_tokens({fileId,tokens:[{name:'--color-ink',type:'color',value:'#223344'}]})` 准备新建。仅在 create 步骤额外传 confirmName，值为带双横线的完整变量名。该步骤会立即新增共享变量。
- `set_tokens({fileId,tokens:[{name:'--color-ink',newName:'--color-text',value:'#334455'}]})` 按名称更新。newName 和 value 至少提供一个。同值会跳过。更改变量可能影响引用它的所有图层。
- 支持三、四、六、八位十六进制、rgb()、rgba() 和 transparent。透明度写入时取整到百分比。半透明变量只改名时会保留透明度。改色时需明确提供透明度，如 #22334480 为 50%，#223344FF 恢复不透明。颜色值和透明度分开提交，stage_opacity 和 commit_opacity 只操作原生 Color opacity。半透明写入只通过模拟窗口验证。
- 每批最多 50 项写入。改动逐项提交，关闭后重开核对。persisted 为 false 表示未核验云端保存。删除、描述、别名和其他类型尚不支持。cancel_tokens 传 jobId 放弃剩余步骤，保留已经提交的内容，也不会关闭弹窗。出现 stopped 时检查 results 和当前界面，不要重放整批操作。

## 设置和读取字体

已确认的文字层可用 update_styles 指定字体。新建时，write_jsx 和 write_html 也能在文字层上设置同一组样式。先用 get_font_family_info 检查本机记录，最终以 Paper 菜单中的实际选项为准。

~~~js
await paperUI.call('update_styles', {
  fileId,
  updates: [{ nodeIds: [nodeId], styles: { fontFamily: 'Microsoft YaHei', fontWeight: 700 } }]
})
~~~

~~~jsx
<span style={{ fontFamily: 'Microsoft YaHei', fontWeight: 700 }}>78</span>
~~~

~~~html
<span style="font-family:Microsoft YaHei;font-weight:bold">78</span>
~~~

- fontFamily 只接收单个名称。只指定字体族时不主动选字形。fontWeight 接受 normal、bold 或 100 至 900 的整百数。只传字重时按正体查找，只传 normal 或 italic 时按 400 查找。字体不提供该字形或结果不唯一时停止。
- 调用方检查每一步后再发 continue_styles 或 continue_insert。若 next.reviewRows 或 next.args.reviewRows 为 true，先在截图中找到名称完全相同的行，再传 familyRow。比如第一行确实为 Inter 时传 `{position:1,name:"Inter"}`。不要把 Inter Tight 当成 Inter。
- 出现 next.reviewFont 时，在最新截图的 Text 属性栏核对实际值，通过 observedFont 返回读到的 family、style。不要把请求值直接当成截图结果。遇到截断、混合字体或看不清的字形就停止。菜单关闭后会重新检查图层。操作分次提交，失败时可能已有部分修改。
- 成功的批量更新在 verifiedNodes 中标明 fontReview。创建结果带 verifiedTypography、fontReview 和已核对的 snapshot。可用节点引用调用 get_computed_styles、find_nodes、get_jsx。单层示例见[读回的 JSX](../examples/FontText.readback.jsx)。

读取已有文字层时，先通过 select_layer、begin_rename、cancel_field 确认目标，检查 nodeCheck.matched。然后无参数调用 get_screenshot，核对返回的 nodeReference 及右侧 Text 属性栏。以下示例仅适用于实际显示 Inter 和 Regular 的情况。

~~~js
const screen = await paperUI.call('get_screenshot')
// 先检查截图，再单独执行下一次调用。
const result = await paperUI.call('get_computed_styles', {
  fileId: screen.file,
  nodeIds: [screen.nodeReference.nodeId],
  observedFont: { screenshotRevision: screen.revision, family: 'Inter', style: 'Regular' }
})
~~~

若还需导出正文，记录字体后再用 begin_text、end_text 检查全文。字体名和字形由调用方从截图辨认，适配器不做 OCR，无法独立验证转录是否准确。它会检查截图版本、选区、可见文字与属性，按字形名称换算常见字重。截图必须是当前会话最近一次观察，确认记录和截图均须在 45 秒内。过期后要重新检查。不会把当前选区的字体填入历史快照，也无法判断每个字符最终使用的回退字体。

## 按字体名称查询

在目标文件打开时，调用 get_font_family_info，传入当前 fileId 和 familyNames。无需打开面板或改动选区。

```js
await paperUI.call('get_font_family_info', {
  fileId: observation.file,
  familyNames: ['微软雅黑', 'Arial', 'Segoe UI Variable']
})
```

每次可查 1 至 50 个名称。fontsPerFamily 按传入的名称返回结果。groups 按斜体、倾斜、宽度类别及可变轴分组。styles 保存各字体的名称、字重和可变轴，instances 保存命名样式对应的坐标。可变字重范围以 wght 的 min 和 max 为准，weights 只列出字体记录的默认字重。

桌面查询的 available 表示在 Windows 系统或当前用户字体目录找到了匹配记录。目录扫描限 4096 个 TTF、OTF、TTC 或 OTC 文件，结果在内存保留 60 秒。incomplete 表示未能完整读取，unsupported 为文件头无法识别的数量。只返回请求的字体，不返回本地路径。没有查询 Google Fonts，也不判断 Paper 文件是否正在使用某字体。

本地草稿的同名工具还会用离线 Edge 测试 CSS local()。metadataFound 表示本机文件匹配，available 表示至少一个名称加载成功。directNameMatch 表示直接使用请求名称成功，matchedLocalName 记录实际成功的名称。两种测试都不能保证 Paper 的渲染结果。要读取所选文字在 Paper 中可用的样式，请打开 Font style 菜单后不传参数调用。

## 原生静态网格渐变

选择 Static Mesh Gradient 后，get_node_info 的 node.shader.props 包含可见参数。get_jsx 返回公开 React 包的导入语句和标签。适配器只解析静态语法，不安装和执行这个包。参数名与单位参照 [Paper Shaders 文档](https://shaders.paper.design/static-mesh-gradient)。没有读到的颗粒效果、约束和隐藏项不写入代码。

新建时，把 [JSX 样例](../examples/StaticMeshGradient.input.jsx) 传给 plan_insert。回到 Design，确认已取消选区并检查画布中间的放置位置。write_jsx 使用 insert 模式打开 Shaders 面板。核对 next 后按次调用 continue_insert。Paper 默认添加 800 × 600 的着色器，可能遮挡原有内容。新建只接受四个不透明的六位十六进制颜色，或省略 colors 保留原生默认值。

### 按顺序修改渐变

先用 select_layer、begin_rename 和 cancel_field 核对各个图层，确认 nodeCheck.matched。也可用同一桌面会话的 inspectionId。下面的请求先修改混色，再设置旋转。第二项沿用第一项产生的混色值，所以不会第二次输入 55。

~~~js
const plan = await paperUI.call('update_props', {
  fileId,
  updates: [
    { nodeIds: [nodeId], props: { mixing: 0.55 } },
    { nodeIds: [nodeId], props: { mixing: 0.55, rotation: 180 } }
  ]
})
~~~

核对 plan 中的 before、after 和 ops。首次调用不修改画布。每次检查 next 后，把最新的 continueWith 传给 continue_shader_batch，一次只执行一步。同一项可包含多个不同节点，跨项可重复同一节点。最多处理 100 个目标，重复项也计数。写入前后要重新核对图层和参数，完成时检查 finished、verified 和 results。出现 stopped 后检查当前输入框与已提交的值，不能自动重试。

仅支持 StaticMeshGradient 的已识别属性，不支持非空 resetProps、普通组件参数或变更颜色数量。按字段写入，后续失败时已经完成的修改会保留。下面是旧版单节点即时输入方式。

~~~js
await editPaper('update_props',{
  updates:[{nodeIds:[observation.nodeReference.nodeId],props:{mixing:0.55}}]
})
~~~

检查 staged 和 after.node.shader.fields.mixing。若显示输入 55 且 next.phase 为 commit，单独执行下列操作。

~~~js
await editPaper('continue_props',{phase:'commit'})
~~~

数值字段按面板显示精度写入。0.55 对应 55%，角度使用整数度。修改颜色时，传完整的等长 colors 数组，只改不透明色。单次更新限一个图层，可包含多个属性。next.phase 为 stage 时，核对下一项再用 continue_props 传 stage。全部完成后检查 verified 和 committed，切换图层再重新选中核对。

各字段依次生效。中途停止时先检查已提交项和当前输入框，避免重放整批更新。撤销可能先回退选区，逐步核对属性和图层数量。此入口不支持 resetProps、普通组件实例或其他着色器。

## 原生组件与图层顺序

### 批量重置实例

**重置整个实例会丢弃其中所有覆盖，包括子层的文字、样式和尺寸改动。** 只需重置子层时，不要改用整个实例的 ID。

先核对每个实例行，调用 `reset_overrides({fileId, nodeIds})`。可传入同一桌面会话的 inspectionId。普通 stdio 客户端只能预览。桌面会话返回 plan，核对后将最新 continueWith 交给 continue_overrides。无覆盖的实例只确认身份并返回 unchanged，不打开重置菜单。

仅当下一步为 commit_reset 且已确认具体实例及后果时，才附加 confirmNodeId 和 discardAllOverrides=true。确认只对当前实例和当前步骤有效。工具会重选并核对实例、位置和覆盖状态。results 只记录已核对的实例，override 为 cleared 表示复查时未再看到重置按钮。尚不能逐项确认隐藏属性或插槽。若图层结构改变或回读不符，停止并检查，先前完成的重置不自动回滚。

- select_panel 传 Components，list_components 读取 components.count 和 visible。组件面板的行索引随界面改变，不是组件 ID。查看后切回 Design。
- 在 Design 中调用 open_layer_menu，传目标行 index、name 和文件、页面、版本信息。菜单打开后暂时不返回图层，避免将菜单文字误作图层。核对 menuTarget、属性及 components.commands。传原 index、name 和最新版本给 create_component_from_layer 将目标转为组件实例，或给 reorder_layer 传 direction 改变层序。可用方向为 forward、backward、front 和 back。关闭菜单后重新查找行。位于边界时命令可能无效果。
- 若需保留普通图层，先 duplicate_nodes 并确认副本。组件创建后检查 components.instance 及 Components 面板。此路径不会获得主组件 JSX 源码。
- 重置实例会清除整个实例的覆盖，包括子层改动。确定要清除全部覆盖后，核对 components.instance.name、reset 和坐标，向 open_reset_menu 传 name、resetIndex、expectedX、expectedY。检查菜单中确实有 Reset instance。调用 reset_overrides 时加上最新 revision、commandIndex 和 discardAllOverrides 为 true。检查 resetControlCleared 并重新选中确认样式。不能用该工具只重置一个字段。

## 用 JSX 放置组件实例

1. 打开 Components，调用 list_components。仅在列表完整、搜索框关闭且目标名称唯一时，使用对应行的 jsx。若已经选择了未覆盖的实例，也可调用 get_jsx 并传 asInstance 为 true 获取默认实例的导入语句。直接点击组件行会在画布上新增实例。
2. 以 plan_insert 预检，format 为 jsx，source 用刚才的 jsx。当前支持一条默认导入和一个同名自闭合标签，不支持参数、插槽或子内容。组件标识由文件和唯一名称生成，供本地适配器使用。重命名后需要重新读取，同名删除重建无法区分。
3. 切回 Design，确认图层列表和当前页面。write_jsx 传 mode 为 insert 和上述 jsx。核对返回的库行，使用 continue_insert 执行 place_instance。Paper 会在默认位置放置一个关联实例，可能与现有内容重叠。
4. 检查新实例属性后，用 continue_insert 执行 select_panel 回到 Design。核对 verified、原有图层顺序和多出的一行。验证失败时可能已写入，不要盲目重复。需要调整位置时再单独修改坐标。

测试页曾从 PageCount 读出导入语句，再用该语句生成新实例。可见行由 14 增至 15，画布出现第二个 7，属性面板显示 PageCount 且没有重置按钮。撤销后恢复了原来的 14 行和 8 段文字。

## 评论面板

在 Design 中可直接调用 `list_comment_threads({fileId, pageId, search, sortField:'page'})`。只有 fileId 必填。用 `list_comment_thread_authors({fileId, pageId})` 读作者选项。pageId 需先通过 select_page 核对，currentPageOnly 使用当前页的已核对名称，显式 pageId 优先。未指定页面时选择 Any page。页面筛选只改评论视图，不切换画布页面。

~~~js
globalThis.discussion = await paperUI.call('list_comment_threads', {
  fileId: observation.file, search: 'Paper Local', sortField: 'page'
})
nodeRepl.write([discussion.next, discussion.filter, discussion.value])
~~~

每次检查 next、filter、item 后再推进一个步骤。read 只做第二次观察。完成后检查 restored、verifiedFilters、filters、empty 和 complete。成功时会还原原搜索词、排序、作者和页面选项。从 Design 发起的查询最后会回到移动工具，原先打开的侧栏会保留。

~~~js
globalThis.discussion = await paperUI.call('continue_comments', discussion.continueWith)
nodeRepl.write([discussion.next, discussion.filter, discussion.item, discussion.reason, discussion.restored])
~~~

- 仅唯一作者名称可获得当前会话的临时 ca1. 引用，用于 threadAuthorUserId。重新列作者或超过两分钟后失效。不能确认真实用户 ID、活动统计、作者是否为首条发言者或其页面归属。
- 侧栏支持按页、最新优先和最早优先。createdAt 映射到时间顺序，不能确认排序依据是首条发言还是最近活动。按最近更新时间、按页倒序、仅搜索首条消息、按参与者和固定节点过滤均未接入。
- 两次观察一致且明确显示空提示时返回 threads 为空数组。其他情况下 threads 为 null。limit、offset 和 previewLength 只用于可见行及行预览。状态开关没有可靠的可读选中值，statusVerified 为 false。显式查询 resolved 或 all 会被拒绝。不要将空视图当作全文件没有讨论。
- cancel_comments 传 jobId 放弃计划，保留当前侧栏状态。中断后对照 initial 核对筛选条件，必要时手动恢复。侧栏只读，不会发言或修改处理状态。

不传参数时仍可使用下面的逐步操作。

- 在设计页调用 open_comments，查看 comments.filters、search、empty。此时画布处于评论工具模式，避免点击画布。适配器识别到评论面板后会拦截普通设计输入，包括提交、撤销和绘图。用 close_comments 回到移动工具。
- open_comment_filter 传 filter 为 page 或 author，expected 为当前值。检查 options 后，用 select_comment_filter 传 filter、index 和 name。作者下拉框打开时可用 list_comment_thread_authors 读取候选名称。保留同名项，排除第一行 Anyone。
- search_comments 只改搜索框，传 expected 和 query。记录原来的页面、作者和搜索值，查看后恢复。list_comment_threads 返回当前面板可见结果。empty-view 对应空面板提示，no-matches 表示筛选无匹配。两者均只代表当前视图。
- 没有明确空提示时，threads 为 null，comments.visibleRows 保留可见内容供核对。无法自动判断线程边界、回复、作者 ID 或用户统计。接口不发布评论。

### 单条讨论与状态变更

此流程仅在模拟窗口验证。测试文件没有非空评论可供核对。真实客户端的按钮名称、角色、索引稳定性均待验证。

1. 保持评论侧栏打开。无参数调用 list_comment_threads，查看最新截图和 comments.reviewRows。根据截图确认一条讨论的可见首尾行，包括该讨论的状态按钮。无法确认范围时停止。
2. 给 bind_comment_thread 传 file、page、revision、firstIndex、lastIndex、reviewedSingleThread=true。首尾使用 reviewRows 中的 index。内容重复、出现多个状态按钮、页面变化或缺少截图时不会绑定。每次绑定都替换上一个引用。
3. 给 get_comment_thread 传 fileId 和刚获得的 commentThreadId。ct1. 引用只对当前会话、当前视图有效，45 秒后过期。visibleText 会包含姓名和时间等可见标签，complete 恒为 false。没有明确状态按钮时 status 为 null。不能读取隐藏回复、表情反应、附件或固定节点。
4. 仅在需要修改共享讨论状态时给 set_comment_thread_status 传 fileId、commentThreadId 和 status（open 或 resolved）。相同状态会跳过。否则仅生成预览，要求侧栏只有一个符合规则的具名按钮，且未打开回复输入框。
5. 改变处理状态会影响其他协作者。核对截图、评论正文和目标状态并取得授权后，给 continue_comment_status 传预览中的 file、page、revision、planId、thread.commentThreadId 对应的 commentThreadId、desired 对应的 status 以及 confirmChange=true。每个计划只能用一次。只有原位置出现相反动作且其他内容保持一致时才返回 verified=true。此结果不证明云端保存。如果讨论消失或响应丢失，先查看实际界面，切勿重复点击。

## 从 JSX 函数创建组件

使用 [PageCount 输入](../examples/PageCount.input.jsx) 这样的单个导出函数，也可用 `export const Tide = () => <div><span>42</span></div>` 或在声明后单独写 `export default Tide`。函数名用大写字母开头，根节点为 Flex 容器。只解析静态返回值。不能使用参数、导入、事件处理器、函数调用或外部变量。

1. 用 plan_component 传 module 预检。若返回 requiresWindowsText，检查宿主的原生文字能力和 temporaryText。中文正文遵循[单行文字实验](WINDOWS-TEXT.md#用-html-或-jsx-新建中文文字层)的限制。
2. 在 Design 调用 `write_jsx_component({fileId,jsx})`，jsx 为完整模块。首次调用只返回计划。检查 prepared、name、plannedNodes 和 next，再用 continue_insert 逐步执行。若两个标签可用，先切到 Components 检查完整列表和重名，再切回 Design。检查通过后才进入选点步骤。检查 keepInstance 和 requiresRemovalConfirmation。Design、Components 和页面列表可见时默认准备移除临时实例。指定 keepInstance=true 可保留实例，指定 false 而面板不齐时会在创建前停止。传 componentId 会拒绝更新。旧版传 mode 为 create、keepInstance 为 true、module 和最新文件、页面、版本时会立即开始第一步。
3. 转换后再次核对库中只新增一个目标名称、原先名称仍在，回到 Design 核对画布及无覆盖的实例。libraryVerified=true 时可得到本地 componentId 和 instanceJsx。要额外放置一个默认实例，再用 write_jsx 的 insert 模式传入 instanceJsx。此引用基于文件和组件名，改名或删除重建后需重新核对。
4. 若计划要求移除实例，先打开再取消图层名称编辑，核对名称、位置和本地节点引用。到 remove_created_instance 时停下。**删除会移除新实例及全部子层，包含折叠内容。** 用户明确同意后，才把 next 的 nodeId、name 和 includingDescendants=true 放入 confirmDelete，传给 continue_insert。此时调用 cancel_insert 可保留实例。
5. 删除后继续核对原可见图层顺序、文字和完整组件库。只有 instanceRemoved、canvasRestored 和 libraryVerified 都为 true 才通过。未核实隐藏内容或云端保存。此移除流程仅在模拟窗口验证。
6. 若标签不可用，libraryVerified=false，需用 list_components 另行核对。取消不会撤销已执行的步骤。conversionInputSent=true 或移除结果不确定时，先检查组件库和画布，避免重复操作。

## 按组件引用重建 JSX

在 Components 读取完整列表，取得唯一名称对应的 componentId。切回 Design，选择没有覆盖的实例，按下节步骤核对每个子层和父级。两分钟内调用 get_jsx_component，传 fileId 和 componentId。多个实例重名或实例已改名时，另传 observedRoot 的 index 和 name。

code 保留图层名。source 为 observed-instance，definitionAvailable 为 false。返回的 preflight.accepted 表示生成结果是否通过本地创建预检。看不到的节点、原始元素 ID、源代码关联、参数和插槽都无法还原，不能据此更新主组件。要在同一页面新建副本，先修改函数名和根图层名。实测样例见 [PageCount.observed.jsx](../examples/PageCount.observed.jsx)。

## 关联项目组件

桌面适配器可以在导出页面时直接引用项目里的 React 组件。下面用实测的 [PageCount 实现](../examples/PageCount.export.jsx) 和 [调用示例](../examples/LinkedPagination.jsx) 演示。宿主在 openDesktop 的第三个参数中指定项目目录和允许读取的文件。

~~~js
const componentProject = {
  root: 'C:/projects/paper-local-mcp',
  components: [{
    filePath: 'examples/PageCount.export.jsx',
    usagePath: 'examples/LinkedPagination.jsx'
  }]
}
const paperUI = await openDesktop(sky, targetPaper, { componentProject })
~~~

1. 在 Components 中用 list_components 读取完整库，取 PageCount 的 componentId。回到 Design，用 inspect_subtree 检查 PageCount 和文字子层，直到 verifiedRange 为 true。
2. 在两分钟内调用 set_component_link。fileId、componentId 来自上一步，nodeId 使用检查结果中根节点的 id。遇到多个实例时可额外传 observedRoot 指定行。

~~~js
const ids = { fileId, componentId }
await paperUI.call('set_component_link', {
  ...ids,
  link: { filePath: 'examples/PageCount.export.jsx', exportName: 'default' }
})
const component = await paperUI.call('get_jsx_component', ids)
const result = await paperUI.call('export_jsx', {
  fileId, nodeId,
  reuseLinkedComponents: true,
  outputFilePath: 'examples/PageCount.linked.jsx'
})
nodeRepl.write([component.link, result.sourceLinks, result.code])
~~~

3. 检查 sourceLinks 中的 sourceVerified、renderVerified 和 reused。三者都为 true 时，输出应当类似 [PageCount.linked.jsx](../examples/PageCount.linked.jsx)。outputFilePath 只用于计算相对导入路径，默认按项目根目录下的 PaperExport.jsx 计算。工具返回代码，不写入目标文件。
4. 解除关联用 `await paperUI.call('set_component_link', { ...ids, link: null })`。更换关联时传完整 link。默认只在当前会话保存。开启 componentProject.persist 后，本地记录保存在项目根目录的 .paper-local-links 下，包含组件名、相对路径、关联元数据和校验摘要。清除时将关联值写为空。两种方式均不会修改 Paper。

只支持单文件导出的无参静态函数、带内联样式的 div 和 span，以及直接使用该组件的无参示例。只解析源码，不执行项目代码。具名导出用实际导出名。若项目使用别名，配置项与 link 都要写入相同的 importSource，并且示例中必须实际使用该别名。别名解析关系由宿主提供。暂不支持只有包名的外部依赖。可选的版本、提交和仓库字段仅作为调用方提供的元数据保存。

默认导出保留重建代码并附带本地关联。export_jsx_component 在验证通过后使用项目的默认或具名导出方式。启用复用后，源文件或示例变化、可见内容不匹配、实例有覆盖、子层定位依赖父层等情况会保留重建结果，并在 sourceLinks 中说明原因。组件库记录过期时，无法再把实例与库条目绑定。历史快照、PDF 和普通 stdio 服务不使用这些关联。

## 按节点导出 React

先按“按引用批量读取”核对根节点、文字正文和直接父子关系。父层和子层需要各自通过名称框核对。给 export_jsx 传 fileId、nodeId 和可选的 styles。模块在 code 中，默认导出一个 React 函数，去掉本地节点编号和图层名。无需 PDF、截图或切换选区。

~~~js
const result = await paperUI.call('export_jsx', {
  fileId: observation.file,
  nodeId: rootId,
  styles: 'inline'
})
nodeRepl.write(result.code)
~~~

静态导出保留两分钟内已核对的记录，见 observedAt。普通搜索与写入仍限 45 秒。若已确认直接父子关系但缺少子层属性，会提示重新核对。未检查过或折叠的图层可能没有任何记录，complete 仍为 false。

- 选择 inline 可直接使用内联样式。tailwind 使用任意属性类，需要项目配置 Tailwind 并扫描该文件。参见 [内联样例](../examples/PageCount.export.jsx) 和 [Tailwind 样例](../examples/PageCount.tailwind.jsx)。
- helpers 列出由相同组件名和相同渲染内容复用的函数。带覆盖的实例按已核对图层展开，renderedInstances 列出实例和嵌套覆盖标记。无法读取具体覆盖项、参数和 Paper 原生源码链接。本地关联见上一节。
- 检查 missingAssets、unknownLayouts 和 unknownDirections。图片填充不会自动嵌入模块，静态网格渐变需要项目安装对应的 React 包。非 Flex 容器在所有已核对子层都有相对坐标时采用绝对定位，见 freeLayouts。未读取的字体族、字重和图层效果可能造成差异。

## 从组件实例导出 React

按组件引用导出时，先在 Components 中用 list_components 读取完整列表，保存目标的 componentId。回 Design 核对无覆盖实例、文字和父子关系。两分钟内调用 export_jsx_component，传 fileId 和 componentId。同一组件有多个已核对实例时，用 observedRoot 的 index 和 name 指定其中一个。若包含覆盖，改用 export_jsx 导出具体实例，保留用户改动。未验证本地关联时，默认导出的函数名取自组件库。definitionAvailable 为 false，originalExportKind 为 null。

先展开需要读取的所有图层，逐条核对父子关系。组件文字层有时没有 Aa 标记，选择后按 node.kind 识别。读取每个文字层的全部正文，不能用名称代替。最后选中根实例，调用 export_jsx_component 并传 observedRoot 的最新 index、name。可传 exportName 和 defaultExport。若实例已有覆盖，保留用户改动，换用未改动的实例。工具不会自动清除覆盖。

返回的 code 是静态 React 模块，originalSource 和 propsRecovered 均为 false。partial 为 true，遗漏未确认的图层，方向推断与未知项分别列在 inferredDirections 和 unknownDirections。无法确认字体族、字重、原始参数或组件库源码。工具会把 Fit 映射成 fit-content，复用时检查字体与布局。示例见 [LocalPagination](../examples/LocalPagination.jsx) 和 [PageCount](../examples/PageCount.jsx)。

## 按节点截图

先核对当前选中的节点。检查 exportSettings，要求只有一个 PNG 或 JPG 预设，且当前会话传入了本机的绝对下载目录。get_screenshot 传 fileId 和 nodeId 会点击一次原生导出按钮，在下载目录留下一个文件。它不会添加或修改预设。节点引用必须与选区匹配，成功时 verified 为 true，output.exportId 可在本次会话中复用。

~~~js
globalThis.shot = await paperUI.call('get_screenshot', {
  fileId: observation.file,
  nodeId: observation.nodeReference.nodeId,
  scale: 1
})
nodeRepl.write({verified: shot.verified, capture: shot.capture, warning: shot.warning, after: shot.after})
~~~

核对结果后可以复用原图。以下示例取 1 倍坐标下宽 16、高 30 的区域，按 2 倍输出。

~~~js
globalThis.detail = await paperUI.call('get_screenshot', {
  exportId: shot.output.exportId,
  region: {x: 12, y: 5, width: 16, height: 30},
  scale: 2
})
nodeRepl.write(detail.capture)
~~~

region 从节点左上角算起，超出边界时只取相交部分。scale 范围为 0.5 至 2，按节点调用默认 1。单传 exportId 返回原图。capture 中的 sourceRect 使用原生导出像素，upscaled 表示倍率超过原图分辨率，capped 表示触发缩小。处理的原图最多 2400 万像素。缩放和裁切输出为 PNG，最长边 4096 像素，最多约 600 万像素和 4 MiB。若已经生成文件但区域无效，只用 exportId 重试，不要重复点击导出。

## 真实画板导出

示例下载目录为 C:/Users/example/Downloads。换机器后需传入系统的实际下载目录。若省略 downloads，原生导出仍可能写出文件，但不会返回已验证的导出编号。工具只匹配本次动作后新增的单个同名文件。重名歧义、超时或超过 24 MiB 会返回未核验，先检查下载目录，避免重复导出。

### 按节点导出文件

传当前 fileId、可选 pageId 和 nodes。单个节点刚通过选区核对时立即导出，其他情况先返回计划。节点编号来自已核对的本地图层。每个节点需已有一条可读的原生预设，工具不更改导出设置。

~~~js
globalThis.files = await paperUI.call('export', {
  fileId: observation.file,
  pageId: observation.page,
  nodes: { [rootId]: [
    {format:'png', scale:'2x'},
    {format:'png', scale:'1x'},
    {format:'jpg', scale:'28h'}
  ] }
})
nodeRepl.write([files.outputs,files.operation,files.reason])
~~~

每次最多指定 12 个节点，每个节点最多 8 种输出。也可传 `nodes:'nodes-with-exports-only'` 逐行检查当前可见的最多 100 行，明确没有预设的行列在 skipped。折叠和不可见部分不会自动展开。原生 PNG 或 JPG 可按倍率 x、宽 w、高 h 或短边 p 缩小，JPG 用白底。PDF、WebP 和 AVIF 要求与现有预设的格式及倍率一致。暂不支持视频、SVG、自定义 PDF 质量或重采样策略。

合并时使用 `export_combined_pdf({fileId,nodeIds})`。工具重新导出各层，按属性面板的 Y 再 X 排序。应选择同一坐标系中的画板，嵌套层的相对位置不能代表整张画布。多页缺少坐标时会停止。order 列出页序，rasterized 表示含位图页。原生 PDF 页直接复制，PNG 和 JPG 转为位图页。

两种导出都应先检查 operation 和目标，再逐次将 continueWith 传给 continue_export。核对 finished、verified、sources、outputs 或合并文件 path。源文件和已生成的文件都会留在下载目录。cancel_export 传 jobId 放弃后续步骤，若 editorOpen 为 true，检查后用 cancel_field 退出名称框。出现 stopped 时请先检查已生成的文件。

### 按当前选区或导出记录操作

1. 选中一个画板并核对名称与尺寸。检查 exportSettings，若只有 add，调用 add_export_preset。这会在选中图层上保留一条导出预设。
2. 需要切换格式时 open_export_formats，再 choose_export_format 传 format。按当前面板的实际倍率调用 export，传精确的图层名 name、format 和数字 scale。成功后检查 verified、output.path 和 output.exportId。
3. 用新导出的 PNG 调用 paperUI.call('get_screenshot',{exportId})，image 字段是图层导出的 MCP 图片。无参数调用仍显示整个窗口。用 PDF 的 exportId 调用 export_jsx，返回可解析的扁平 JSX 和 runs。仅支持实测的单页 Identity-H 字体编码子集，忽略不支持的文本段，不能恢复原始控件和布局关系。
4. export_combined_pdf 接受按页排列的 ids，仅使用同一会话中已验证的 PDF、PNG 和 JPG。最多保留 12 个文件、合计 64 MiB。图片页按 96 dpi 换算为 PDF 点，原生 PDF 页沿用导出尺寸。
