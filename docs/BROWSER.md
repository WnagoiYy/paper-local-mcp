# Paper Local 网页节点与文字试验

公开页面的节点查询已在真实 Paper 网页验证。配对扩展的编辑、保存仍只经过离线样例测试。两个入口都不连接 Paper.exe。

## 直接读公开页面

将页面链接固定在 MCP 配置中。Windows 使用已安装的 Edge，其他系统使用 Chrome。首次查询会启动临时无头浏览器，访问公开页面并渲染，不使用现有登录状态，不需要配对。服务关闭时浏览器退出。

~~~json
{
  "mcpServers": {
    "paper_public": {
      "command": "node",
      "args": ["C:/projects/paper-local-mcp/cli.mjs", "--public-page", "https://app.paper.design/file/01M9XS72MBY0PWN3VYW0WG7GQT/Pa1"]
    }
  }
}
~~~

这个入口注册 14 个查询和导出工具。只接受包含文件和页面 ID 的链接，不带选区、查询参数或片段。不会申请权限或打开登录页供用户操作。首次加载依赖网络，当前画布以外的图层可能未渲染。

### 按节点截图和导出

`--public-page` 和 `--browser` 均支持以下工具。先从 get_basic_info 或 find_nodes 取 fileId 和实际节点 ID。默认草稿服务中请加 `browser_` 前缀。

配对模式需要扩展 0.6.0 或更高版本。扩展按请求读取目标子树，在本机独立的离线浏览器中根据计算样式和文字重建图层。它不截取标签页，不改变原页面，也不下载文件里的字体。内置 Geist 和 Inter 拉丁字形，其他字体使用本机字体。缺字、字体版本、复杂排版和局部样式可能造成差异。

配对模式每次最多读取 400 个元素和文本节点，数据上限 250 KiB。遇到外部图片、SVG、画布、活动编辑框或无法还原的嵌入元素时会拒绝导出。退出编辑后可重新请求。生成图片后会再次读取目标子树，丢弃期间发生变化的结果。

- `get_screenshot` 接收 fileId、nodeId，返回 PNG。scale 为 0.5 到 2，默认 1。可传 region 指定节点内的 x、y、width、height，按原始尺寸计算。
- `export` 接收 fileId 和 nodes。每个节点可选 png、jpg、webp、avif 或 pdf。scale 支持倍数 `2x`、宽度 `300w`、高度 `200h` 或短边 `100p`。
- `export_combined_pdf` 接收 fileId 和 nodeIds，按传入顺序生成多页 PDF。每页是位图，按 96 CSS 像素对应 72 点换算页面尺寸。

~~~json
{
  "fileId": "01M9XS72MBY0PWN3VYW0WG7GQT",
  "nodes": {
    "d143": [{"format": "png", "scale": "2x"}, {"format": "webp", "scale": "200w"}]
  }
}
~~~

文件默认保存到用户目录下的 `.paper-local-mcp/exports`，也可用 PAPER_EXPORT_DIR 指定目录。每次生成独立文件，返回 files 中的绝对路径。一次最多 12 个输出规格或 PDF 页面，每张最多 1200 万像素。仅截图不会写文件。

截图时，独立浏览器临时隐藏画布其他内容，去除目标根层的旋转和画布缩放，再分块渲染。无法保留依赖相邻图层的混合效果或父层裁剪。动画和延迟加载的背景可能影响拼接。若截图前后的文字、图层或部分计算样式发生变化，服务会拒绝本次结果。

在 [shadcn/ui 公开样例](https://app.paper.design/file/01M9XS72MBY0PWN3VYW0WG7GQT/Pa1) 上，使用 stdio 客户端查询到 250 个标记节点。用 find_nodes 传 textValue 为 `*library*`，找到 `d143.b.text-0`，再向 get_children 传入父级 `d143.b`，返回了同一节点。页面内容和 ID 可能变化。源码下在 PowerShell 中运行以下命令可联网复测。

~~~powershell
$env:PAPER_PUBLIC_TEST = '1'
node --test tests/public-page.test.mjs tests/paired-raster.test.mjs
~~~

## 按 ID 查询

公开页面入口可直接查询。若使用扩展，运行 `node cli.mjs --browser`，按下方步骤配对。连接管理仍用 browser_connect、browser_status、browser_disconnect。其余工具使用 get_children 等名称。默认草稿服务里的网页工具另有 browser_ 前缀。

1. 调用 get_basic_info 查看 fileId、pageId、hierarchyAvailable 和 roots。没有标记或标记冲突时，层级查询不可用。
2. 用 `get_children` 传 `{"fileId":"test","pageId":"p1","nodeIds":["card"]}`，示例 ID 需替换为上一步结果。parents 中的 children 只包含下一层带标记元素。get_tree_summary 另支持 depth，默认 3，最大 10。
3. get_node_info 和 get_computed_styles 接受同样的 ID。find_nodes 用 fileId、可选的 nodeId 限定分支。name 匹配图层名片段，textValue 匹配文字内容，支持星号通配符。图层名可能为空。查询结果本身不授予编辑权限。
4. get_jsx 和 export_jsx 接受 fileId、nodeId 和可选的 styles（inline 或 tailwind）。前者返回静态 JSX，可加 includeRootPositioning 保留根节点定位。后者生成可编译的 React 默认导出。每次最多读取 200 个已渲染节点、40 层子节点。公开页面模式保留当前文件的单张背景图直链和尺寸、位置、重复方式，linkedImageNodes 列出引用这些链接的节点。代码中未嵌入图片字节，渲染时仍需联网。配对模式省略图像直链。矢量路径、字体文件、组件定义和没有节点标记的包装层可能缺失。omittedAssetNodes 列出检测到缺失素材的节点。

get_tokens 从已渲染图层读取 CSS 变量，支持 json、css 和 tailwind。namePattern 可传 `--color-*`。rawName 保留网页的 `--x-` 前缀，类型按变量名归类。同名变量在不同图层取值不同时列入 unresolved。get_computed_styles 的 tokenBindings 只显示可核对的内联变量绑定。find_nodes 的 filters 可以组合多个条件，例如 `[{"styleName":"color","styleValue":"var(--color-background)"},{"styleName":"fontSize","styleValue":"12px"}]`。

get_fill_image 接受 fileId、nodeId。仅支持节点自身引用的同文件 PNG、JPEG 或 WebP 直链。服务不传凭据、不跟随重定向，下载后重新核对节点。width 和 height 是原始文件尺寸，layerWidth 和 layerHeight 为图层尺寸。上限 24 MiB 和 4800 万像素，超过 4 MiB 的原图以 JPEG 预览返回。

get_font_family_info 接受 fileId 和 familyNames 数组。families 记录页面文字的首选和回退字体出现次数、示例节点及浏览器登记的字体。fontsPerFamily 记录本机扫描到的 OpenType 字体。CSS 字体栈不能确定每个字形实际采用了哪款字体。

每次查询重新读取 data-paper-node-id 或 data-node-id，按 data-parent-id 或最近的带标记祖先建树。重复 ID、父级冲突、缺失父级或循环会阻止查询。未挂载元素和没有标记的中间层可能缺失，因此 complete 始终为 false。DOM 层级与 Paper 文档内部层级是否一致尚未验证。

## 连接

1. 使用者允许加载扩展后，在 Chromium 测试配置中加载 [browser 目录](../browser/manifest.json) 的未打包扩展。扩展仅声明 activeTab 和 scripting，未要求常驻站点权限、调试权限或剪贴板权限。
2. 在已登录的 Paper 网页中打开目标文件和页面。调用 browser_connect 获取一次性配对码。在当前页的扩展弹窗中输入。配对码有效期为 5 分钟，不要放进项目、截图或工单。扩展 0.3.0 起可给 browser_connect 传 `{"fileId":"sample","pageId":"one"}` 限定目标。请替换为文件链接中的实际 ID。
3. 用 browser_status 检查连接及配对的 fileId、pageId。扩展每次查询都核对标签页和浏览器文档 ID。切换文件、切页、关闭或重载后需要重新配对。使用结束时调用 browser_disconnect 或点击断开连接。

## 配对后的选区与文字

以下示例使用 `--browser` 独立服务。在默认草稿服务中，给设计工具名称加上 `browser_` 前缀。

普通图层选区只能读取。get_selection 检查带节点 ID 的可见元素是否有明确的 aria-selected 或 data-selected 标记。selectionVerified 为 false 时无法确定选区，不能据此断言用户未选中任何图层。

在可编辑的文件中，把光标放进一个纯文字层，或全选正文。调用 get_selection，核对正文和节点 ID。若 wholeLayerUpdateAvailable 为 true，以下调用会替换整层文字。选中部分正文时会拒绝写入。

~~~json
{
  "fileId": "sample",
  "updates": [{"nodeId": "row.b@a[2]", "html": "新标题 🌄"}]
}
~~~

只支持当前一个编辑框。服务会核对正文、选区、编辑元素和节点标记。移动光标、换页、重新配对、替换编辑框、重复 ID 或选区过期都需要重新读取。

扩展 0.5.1 起，退出编辑后用同一 fileId 和 nodeIds 调用 get_node_info，可查看节点的 writeReadback。保持 MCP 进程运行，重新加载页面并配对后可再次核对。服务按文件、页面和节点区分记录，只在内存中比较最近 50 个节点的文字摘要，超过 15 分钟失效。比较时统一换行符并将不换行空格视为空格。

| observation | matches 的含义 |
| --- | --- |
| editor-active 或 unavailable | 暂时无法核对，值为 null |
| same-document | 当前文档的正文是否符合上次写入，原页重新配对也属于此类 |
| new-document | 新打开或重新加载的文档中，正文是否符合上次写入 |

即使新文档内容一致，也可能来自浏览器缓存。cloudSaveVerified 始终为 false。服务不会主动刷新页面或持续监听。

### 修改文字样式

扩展 0.7.0 起，browser_status 返回 textFormatting 为 true 表示扩展支持此操作。进入单个文字层，放置光标或全选正文。调用 get_selection 核对正文和 canFormatText。只有可验证、格式统一的文字层才允许修改。每次调用 update_styles 前都要重新读取选区。

~~~json
{
  "fileId": "sample",
  "updates": [{"nodeIds": ["row.b@a[2]"], "styles": {"fontWeight": 700}}]
}
~~~

一次指定一个节点。支持 color（六位十六进制）、fontWeight（400、700、normal、bold）、fontStyle（normal、italic）和 textDecoration（none、underline、line-through）。单独切换下划线和删除线前需先清除原装饰。

扩展 0.8.0 起，browser_status 的 combinedFormatting 表示扩展支持组合格式。get_selection 返回 canCombineStyles 为 true 时，可在同一个 styles 对象里传入多项属性。扩展通过一次浏览器编辑应用组合样式。遇到无法覆盖的继承样式会拒绝写入。wholeLayerUpdateAvailable 为 true 时，使用纯文字和 br 改字会保留受支持的统一格式。

### 同一层内分段设置样式

扩展 0.8.1 起，get_jsx 和 export_jsx 会按行内文字范围导出颜色、字重、斜体、文字装饰、字号、字体、字距、行高和大小写转换。文字包含换行时，导出器会保留换行。原始文字和可见文字无法对齐，或超过 64 段时，omittedInlineStyleNodes 会列出跳过分段样式的节点。

对单个富文本节点调用 get_jsx 时，如果所有分段格式都能通过当前写入接口表示，结果中会包含 innerHtml。把它作为 updates 中的 html 传入 set_text_content 即可复用格式。写入前仍需调用 get_selection，核对目标和 canReplaceInline。仅有 JSX 时，请勿把 JSX 当作 HTML 回传。

get_selection 返回 canReplaceInline 为 true 时，可以用 set_text_content 整层替换行内内容。没有指定样式的片段继承文字层的基础格式。以下示例把价格设为红色粗体，第二行设为斜体。

~~~json
{
  "fileId": "sample",
  "updates": [{
    "nodeId": "row.b@a[2]",
    "html": "价格 <span style='font-weight:700;color:#ff0000'>¥99</span><br><i>有效</i>"
  }]
}
~~~

允许 b、strong、i、em、u、s、span、br。行内 CSS 只接受 color、font-weight、font-style、text-decoration。上限为 64 个文字或换行片段，嵌套最多 12 层。扩展只接收解析后的文字和限定样式。get_node_info 返回 inlineStyles，按顺序记录各段样式和 UTF-16 长度，长度不含换行符。分段替换后的 styleReadback 会检查每段的范围和样式。

服务通过浏览器原生格式命令编辑，检查输入事件、正文和每段文字的实际格式。get_computed_styles 和 get_node_info 的 textStyles 汇总文字样式，mixed 表示各段不一致。退出编辑后，get_node_info 的 styleReadback 会同时比较正文和这四项样式。重新加载、配对后可以再次核对。这个功能在离线测试页验证过，仍需在可编辑的 Paper 文件中验证保存和同步。

### 无法匹配画布节点时

- renderedNodeVerified 为 false 时，先全选正文再调用 browser_get_selection，使用返回的临时 nodeId 和 revision。不能使用查询到的画布 ID 代替临时引用。以下使用默认服务的工具名。
- browser_set_text_content 传入 fileId、revision、旧值 expected，并在 nodeId 加 text 或单条 updates 中选一种。text 可含换行。updates 形如 `[{nodeId, html:"山间晨光 🌤️<br>日出 06:42 &amp; 云海"}]`。仅接受纯文本、实体和换行，不能带格式。若确认是新建的空画布正文，要求 emptyEditor 为 true，传 expected 为空字符串、allowEmpty 为 true。
- 引用只适用于当前编辑元素，45 秒失效，一次写入后必须重新读取。跳过含链接、混合样式或嵌入内容的文字。浏览器可能把新行存为 div 或 br，最终以重新打开后的显示文字为准。
- editorMatches 仅展示浏览器输入事件和文本回读是否符合预期。退出编辑后重新打开同一图层，用 browser_get_node_info 核对，再在桌面端确认是否同步。输入结果不确定时不要自动重试。browser_get_computed_styles 返回的是网页编辑器的 CSS。

## 边界与复查

运行 `node --test tests/browser-worker.test.mjs` 验证文件和页面限制、文档切换、按 ID 更新与重新配对。测试运行扩展的 worker 和真实 stdio 服务，用模拟的 Chrome 标签页与脚本接口连接离线测试页面。尚未在已登录的私有 Paper 文件中核实编辑标记或云端保存结果。

服务启动时不开端口。browser_connect 临时绑定 127.0.0.1 的随机端口，接受单个扩展会话。连接最长 15 分钟，保活消息不读取页面。网页切换和超时会阻止后续写入。请只在可信本机使用。

运行 `node --test tests/browser.test.mjs` 验证 stdio、配对与离线编辑。测试拦截全部网页请求，在离线 Edge 中用合成 HTML 验证空元素和 br 占位、中文多行往返、emoji、纯文本转义、撤销、富文本拒绝和选区变化。测试检查复制、剪切和粘贴事件均未触发。通过模拟扩展端的 WebSocket 客户端调用编辑函数，不安装扩展，不接触实际 Paper 账户。浏览器的 insertText 实现可能因版本或富文本编辑器而异。
