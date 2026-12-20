# paper-local-mcp

Independent MCP tools for local JSX drafts and experimental Paper Desktop editing on Windows. No official Paper MCP connection or clipboard is required. The default server edits local drafts only.

## 快速安装

需要 Node.js 24 或更高版本。发布包托管在 GitHub Releases，可直接用 npm 安装。默认模式生成本地草稿，不会改动打开的 Paper 文件。

~~~sh
npm install -g https://github.com/WnagoiYy/paper-local-mcp/releases/download/v3.1.1/paper-local-mcp-3.1.1.tgz
paper-local-mcp --version
~~~

支持 stdio 的 MCP 客户端可直接使用以下配置，无需全局安装。

~~~json
{
  "mcpServers": {
    "paper-local": {
      "command": "npx",
      "args": ["-y", "https://github.com/WnagoiYy/paper-local-mcp/releases/download/v3.1.1/paper-local-mcp-3.1.1.tgz"]
    }
  }
}
~~~

在 Codex 中，完成全局安装后可选用以下入口。Windows 前台模式需要 x64 Windows 和 .NET 8 Desktop Runtime，压缩包已包含编译后的辅助程序。

~~~toml
[mcp_servers.paper_local]
command = "paper-local-mcp"
args = []

[mcp_servers.paper_design_local]
command = "paper-local-mcp"
args = ["--windows-design"]
~~~

Windows 前台模式默认只读。需要改样式时追加 `--allow-styles`，需要改已全选的单行文字时追加 `--windows-text`。请先在测试文件中验证。详见 [Windows 配置与限制](docs/WINDOWS-DESIGN.md)。

命令行版本将草稿和导出文件放在用户目录的 `.paper-local-mcp` 中。源码入口 node server.mjs 默认使用 .local/，已有根目录 drafts.sqlite 时继续读取旧库。可通过 PAPER_LOCAL_DB 和 PAPER_EXPORT_DIR 自定义路径。

## 源码目录

- `docs/` 存放专题文档和接口清单，`native/` 存放 Windows 辅助程序及其测试。
- `src/server/` 负责本地草稿和服务注册，`src/design/` 放节点、文字和样式处理。
- `src/web/` 负责网页连接，`browser/` 是可以单独加载的扩展。
- `src/windows/` 和 `src/desktop/` 分别负责 Windows 服务和桌面适配器，`src/export/` 负责代码和文件导出。
- `tests/` 放 Node 测试，`scripts/` 放校验工具。使用 `npm test` 和 `npm run verify` 检查项目。

## 功能范围

本机服务 paper_local 独立启动。按需读取，不运行常驻文档观察器。

普通客户端可单独启动 [Windows 前台设计服务](docs/WINDOWS-DESIGN.md)，通过一个 stdio 连接查询选区和属性，按需开启样式及单行文字修改。已验证服务启动和工具发现，读写仅在模拟窗口测试。默认配置未启用。

可选的 [Windows 前台文字实验](docs/WINDOWS-TEXT.md) 让普通 stdio 客户端通过 get_selection、get_node_info、get_jsx 和 set_text_content 处理整段选中的单行文字。允许原生输入的独立宿主也可接入批量 set_text_content，逐层替换中文并重新打开核对。默认关闭，尚未验证原生模块能否在真实 Paper 中写入并保存。

- 直接操作 Paper 时，Codex 通过桌面适配器读取编辑器界面，使用原生图层面板、属性框和画布工具。真实操作需要 Paper 窗口和 Codex 电脑操作宿主。
- [批量修改样式](docs/DESKTOP.md#批量修改样式) 可分别设置纯色填充的透明度、图层透明度和混合模式。已在测试画框上修改、重选核对并恢复。
- 需要完整静态 JSX 树的批量生成、样式检查和导出时，用独立草稿服务。草稿文件存入 SQLite，不会自动写入 Paper。
- [浏览器扩展](docs/BROWSER.md) 是实验功能。离线 Edge 页面已通过空白输入、多行中文替换与撤销测试，尚未在真实 Paper 网页验证。默认关闭。

当前 server.mjs 不启动 Paper CLI，不调用官方 MCP，不读取或写入剪贴板。历史入口已分离，旧环境变量 PAPER_LOCAL_LEGACY 对本入口无效。既有独立的官方 paper 配置未改动。当前源码的 paper_local 会话应能返回 independent=true、liveTools=0、browserTools=13。

源码新增 [公开页面只读模式](docs/BROWSER.md) 和配对扩展模式。公开页面模式已用真实 Paper 样例验证，支持按节点 ID 查询子层、树摘要、文字和计算样式，截图并导出图片、多页 PDF、JSX 或 React 组件。结果限于已渲染的节点。v3.1.1 安装包不包含这两个独立入口。

若只需要公开网页查询，可直接安装已验证的 GitHub 源码版本。Windows 需要 Edge，其他系统需要 Chrome。源码安装不包含 Windows 原生辅助程序的编译产物。

~~~sh
npm install --ignore-scripts https://codeload.github.com/WnagoiYy/paper-local-mcp/tar.gz/2600abf9fc479bdec106c449d092e5e40675c7ef
node node_modules/paper-local-mcp/cli.mjs --public-page https://app.paper.design/file/01M9XS72MBY0PWN3VYW0WG7GQT/Pa1
~~~

读取图片填充时，get_fill_image 会按需请求 Paper 属性面板显示的公开图片链接。这项功能需要网络。它不传登录凭据，也不跟随跳转。stdio 的 connection_status 通过 assetRequests 单独统计本次服务进程的素材请求，不包含桌面会话和 Paper 客户端自己的流量。

## 在 Codex 中使用

桌面会话支持[按页面 ID 批量改名和设置图标](docs/DESKTOP.md#按页面-id-更新)，以及[按完整 ID 列表排序](docs/DESKTOP.md#页面排序)。首次使用需切页核对 ID，排序需查看完整页面列表。

可以直接说“用 paper_local 独立模式，在 Paper 的 Page 3 找到山野手记 · 独立测试，把副本的时间颜色改为 #FFD089，重新选择后核对，不要改原稿。”

Codex 先调用 get_guide 和 desktop_guide。按照 [桌面连接说明](docs/DESKTOP.md) 加载 [适配器](desktop.mjs)。它在电脑操作宿主里建立标准 MCP 内存会话，不开放网络监听，不依赖 Paper 的进程内部对象。为避免错改，每次只能根据已查看的本次界面执行一个步骤。未选中时先选择图层，检查属性，修改后再次核对。

普通 MCP 客户端可以[导入桌面检查结果](docs/DESKTOP.md#在普通-mcp-客户端查询和准备修改)，按文件和节点查询、导出 JSX，预览改字、样式、改名、复制、排序、删除、[渐变参数修改](docs/DESKTOP.md#按顺序修改渐变)和[实例重置](docs/DESKTOP.md#批量重置实例)。实际写入仍需原桌面会话重新核对。导入后不会自动刷新。

| 路径 | 工具范围 | 关键限制 |
|---|---|---|
| 本机 stdio | 29 个本地工具、1 个图片预览工具、2 个快照工具、13 个可选浏览器工具和 connection_status | 本地草稿 ID 只用于草稿 |
| 电脑操作宿主 | 107 个读取、编辑及分步操作工具，支持按层级批量展开多个分支，跨会话重新定位已核对的可见图层 | 需要可操作窗口。图层引用依赖可见图层列表，受布局和界面语言影响 |
| [读取已有画板](docs/DESKTOP.md#按需读取已有画板) | inspect_subtree 核对可见行、直接父级、正文和样式，生成树摘要与 JSX。7 个查询和导出入口可复用同一份快照 | 首次读取会切换选区，逐步确认。快照只保留本次会话最近 4 份，不包含未展开的内容 |
| [关联项目组件](docs/DESKTOP.md#关联项目组件) | set_component_link 核对本地实现与调用示例。export_jsx 可[直接引用组件](examples/PageCount.linked.jsx) | 仅无参静态组件。关联保存在本地，Paper 与协作者看不到 |
| [创建画板](docs/DESKTOP.md#创建画板) | create_artboard 接收文件、页面、名称和样式。核对后返回可继续读取和改样式的节点引用 | 需要逐步 continue_artboard，在截图上选择空白区域并检查布局方向 |
| [复制、改名和排序](docs/DESKTOP.md#批量复制改名和同级排序) | 可批量生成同父层副本、核对副本子层映射、批量改中文名，按 before、after 或 parentId 和 index 排序 | 需要逐步 continue_layers。同级移动可越过已检查的展开分支。结构变化后需使用返回的新引用 |
| [删除图层](docs/DESKTOP.md#删除图层) | delete_nodes 预览范围，逐一定位并复核。cancel_layers 可取消尚未执行的操作 | 删除包含所有后代。每个目标需临执行前确认。真实测试只到确认步骤，实际删除和结果检查仅通过模拟窗口验证 |
| [批量修改样式](docs/DESKTOP.md#批量修改样式) | update_styles 接收 fileId 和 updates。可给多个同名层分别设置颜色，也可给一个目标改多个属性 | 需要先核对各节点。每步操作后检查界面，分次提交。中断时不会自动撤销 |
| [按引用读取](docs/DESKTOP.md#按引用批量读取) | 保持当前选区，批量查节点、样式、直接子层和树摘要，单独导出内联或 Tailwind JSX | 通常保留 45 秒。插入后可读取带时间戳的较早记录。未核对的子层会缺失 |
| [新建富文本](docs/DESKTOP.md#新建富文本) | write_html 和 write_jsx 能在一个原生文字层中设置多段颜色和下划线，重开逐段复核并[读回 JSX](examples/RichText.readback.jsx) | 新正文限可打印 ASCII 和显式换行，每次创建正文合计最多 256 个字符。分段样式需逐步核对 |
| [多行文字](docs/DESKTOP.md#多行文字) | 用 pre、br 或明确的换行字符串创建原生文字层，按节点更新、逐行核对缩进并[读回 JSX](examples/Multiline.readback.jsx) | 不支持空行、首行前导空格、行尾空格。遇到自动折行或无法确认的选区时停止 |
| [设置和读取字体](docs/DESKTOP.md#设置和读取字体) | update_styles、write_jsx 和 write_html 支持字体族、字重和斜体。可按字体查找文字层并[读回 JSX](examples/FontText.readback.jsx) | 需看截图核对字体名和字形。读取已有文字层时需先确认选区，无法批量识别未查看的字体 |
| [按字体名称查询](docs/DESKTOP.md#按字体名称查询) | get_font_family_info 支持 fileId 和 familyNames，返回 Windows 本机字体的字重、宽度、斜体、可变轴和命名样式 | 未查询 Google Fonts 或文件内字体使用情况。草稿另测离线 Edge 加载结果 |
| 着色器 | [StaticMeshGradient](examples/StaticMeshGradient.input.jsx) 可用 get_jsx 读取、write_jsx 新建、update_props 修改 | 仅已识别的静态网格渐变，按字段逐个提交。其他着色器、隐藏参数和普通实例参数未接入 |
| 图片填充 | 桌面会话可读公开原图和尺寸，stdio 可生成限尺寸 JPEG 预览 | 仅支持可核对的单张 PNG、JPEG、WebP。需要先刷新属性面板并核对目标图层 |
| 节点搜索 | 桌面可组合查询正文、样式和组件实例。草稿支持按子树、继承的样式、直接引用的变量和正文查询 | 桌面仅搜索当前页面可见行，属性和正文须在 45 秒内核对。草稿逐画板用离线 Edge 计算常用样式和行内声明 |
| 文件导航 | 用列表里的临时引用打开文件，按已核对的文件 ID 或网址切回标签。支持新建、改名和归档预检 | 搜索可能遗漏文件。共享资源变更仅模拟提交，移动和恢复未在真实窗口验证 |
| 组件 | 可从静态 JSX 函数创建原生组件、通过 import 放置原生实例、重建实例 React 代码、列出组件、重置实例覆盖 | 创建后可单独确认移除新实例并复查组件库，移除流程仅模拟验证。无法从界面获得主组件原始源码、更新定义或恢复参数 |
| 评论 | 按文件和已核对的页面查询，支持作者选项、排序和文字搜索，成功后还原筛选 | 真实文件只验证了空列表和筛选。按截图核对单条讨论及变更处理状态仅通过模拟测试 |
| [HTML 和 JSX](docs/DESKTOP.md#向指定画板插入子层) | insert-children 可追加静态内容。[replace](docs/DESKTOP.md#在原位置替换子层) 可替换 Flex 内的文字层或已展开分支。普通客户端可预览两种模式 | 替换会删除原层和后代，执行前需确认。真机验证到替换前复查，实际移除仅模拟。暂不支持插槽和顶层替换。[新建中文正文](docs/WINDOWS-TEXT.md#用-html-或-jsx-新建中文文字层) 仅通过模拟测试，默认关闭 |
| [批量改字](docs/DESKTOP.md#按节点更新文字) | set_text_content 支持整层和分段样式，可单独给原有中文词组改色、加下划线。重开后逐段回读，并可导出[混合格式 JSX](examples/InlineText.jsx) | 需要分步执行。可保留原有汉字，新输入限可打印 ASCII 和换行。未验证所有字体与多行组合 |
| 页面、主题与字体 | 已实测单页新建、中文改名、图标设置和还原、按 ID 排序、原生颜色变量读写和字体样式列表 | 排序要求全列表可见、无重名和分隔线。创建并设置图标的组合调用仅模拟验证 |
| [React 代码](docs/DESKTOP.md#按节点导出-react) | export_jsx 按节点导出 [内联样式](examples/PageCount.export.jsx) 或 [Tailwind](examples/PageCount.tailwind.jsx)。export_jsx_component 按本地组件引用核对并导出 | 仅包含两分钟内已确认的层级和内容，无法还原主组件原始源码 |
| [节点截图](docs/DESKTOP.md#按节点截图) | 用 get_screenshot 查询当前已核对的节点，支持 0.5 至 2 倍与局部裁切，可复用导出结果 | 需要已存在的 PNG 或 JPG 预设，原图会保留在下载目录 |
| 原生导出 | 按节点导出多尺寸 PNG、JPG，按面板坐标排序合并 PDF，或从原生 PDF 重建文字 JSX | 依赖已有预设与下载目录。位图转换只缩小，PDF 无法保留原始图层树 |

两种工具集合有重名，不能相加后当作已有同等数量的官方功能。逐项核验见 [49 项对照表](docs/COVERAGE.md)。[设计与审查指南](docs/GUIDE.md) 和 [辅助功能实验](docs/SURFACE.md) 分别记录设计流程和技术边界。

桌面适配器已注册 49 个同名入口。34 项有部分桌面实测，5 项仅做到桌面预检，2 项仅验证了评论筛选和空列表，4 项仅模拟，1 项只验证了[从实例重建组件](examples/PageCount.observed.jsx)，1 项仅支持本地工作标记，1 项为独立指南，1 项仅支持本地组件关联。使用方法见 [桌面连接说明](docs/DESKTOP.md)。

## 实测记录

通过 Dashboard 读取 Recents 文件卡片，切换至 Files 后回到 Recents，双击 Welcome to Paper，确认文件标识与原文件一致。刚打开时页面地址缺少页面 ID，选择 Page 3 后再选 Paper Local · 测试，确认回到原测试页。只导航，未在团队 Files 中创建或更改资源。

将 [PageCount 输入模块](examples/PageCount.input.jsx) 作为 write_jsx_component 的输入，从空白画布分 28 步生成原生组件。面板中核对到 LocalPagination 和 PageCount 两项。PageCount 在 X=373、Y=-87 保留一个实例和 2x PNG 导出预设。回读正文 7、字号 20、行高 28、内边距 6 和 14，原生 PNG 为 80 × 80 像素。对实例重新逐层读取后导出 [PageCount](examples/PageCount.jsx) 和 [LocalPagination](examples/LocalPagination.jsx)。两个导出都通过 React 服务端渲染及再导入预检，未重复创建。原始字体族无法确认，浏览器渲染受项目默认字体影响。

在临时层验证两行正文和下划线，并从 get_jsx 读回换行及文字样式。在 Page 3 的测试卡副本把“日出 06:53 · 云海”改为“日出 06:42 · 云海”，原层保留原文。临时层和测试副本均已撤销。当前环境下 Unicode 按键、直接赋值和拼音输入仍无法稳定输入新汉字。组件子层在图层列表中可能缺少普通文字的 Aa 标记，需要结合正文编辑器和属性栏确认类型。

通过图层菜单把测试页“分页”的副本转换为组件 LocalPagination，保留原分页。Components 面板显示一个组件，画布上对应实例位于 X=145、Y=-87。将实例填充改为 #F2F6FD 后，通过 Reset instance 还原为 #FFFFFF，重置按钮消失。实例移后一层，再移回原顺序。创建动作直接使用电脑操作宿主，创建工具封装另经模拟测试。重置、组件列表和层序通过桌面 MCP 实测。

Paper Local · 测试 页保留了[分页输入](examples/pagination.jsx)生成的 5 个可编辑节点。首次包裹文字时，Paper 改变了被包裹行的界面索引，旧校验停止。撤销该次包裹，修正校验后，沿用已创建的文字 1，以 wrap-text 模式完成了 40 步操作。原生 2x PNG 为 292 × 116 像素。新会话从画布重新确认四条父子关系与三段正文，得到[回读 JSX](examples/pagination-readback.jsx)。回读保留了实际的字号、行高、颜色与间距。外层方向由子层位置推断，内层单个子项无法判断方向。回读结果通过 5 节点预检，未在画布上再生成一份。

Windows 上的 Paper Desktop 0.5.20，Welcome to Paper，Page 3。原稿“山野手记 · 双向编辑”未改。通过原生 Ctrl+D 创建副本，改名为“山野手记 · 独立测试”，底色 #18365D，位置 X=970、Y=208，尺寸 540 × 190。副本末行改为“日出 06:53 · 云海”，字号 18px，颜色 #FFC572。原稿末行仍为 06:52、16px、#EDFFAC。示例时间仅用于验证。测试中新绘制的空白 Frame 已撤销。

同名行的界面索引可能变化，选区地址后缀也可能滞后。现可通过名称框位置、可见列表和地址复核本地引用。已在两个同名 Frame 上验证跨会话重选、单独改色和恢复。一次尝试的重做快捷键触发了系统上另一个应用的截图选择窗，已取消，未保存截图。桌面适配器中已移除该快捷键。

新增页面 Paper Local · 测试 和未绑定的颜色变量 color-field-sunrise。变量从 #FFC572 改为 #FFC573 后关闭重开，再恢复并核对为 #FFC572。测试副本保留 PNG 1x 导出预设。原生 PDF 提取到四段文字、颜色、字号和基线，底部中文为 18px、#FFC572。生成的 JSX 使用绝对定位，文字上缘是估计值。

独立测试页上从空白创建了原生文字 01，包裹在 Flex 容器中。通过 HTML 属性补丁设置水平内边距 20、垂直内边距 10、背景色 #D8EBBD 与圆角 22。子层位置和父层属性复查通过，保留的 2x PNG 预设导出 118 × 88 像素。Page 3 另验证了两个同名 Frame 之间的父子关系，以及标题、时间所属的容器。

## 开发与检查

使用 Node.js 24 和 Windows 版 Edge。在项目目录运行 npm ci，npm test 执行合成界面测试、本地 JSX 与事务回滚、检查报告、样式变量、导出和文件校验。npm run verify 使用临时内存数据库启动当前源码中的独立服务并检查禁用路径。涉及真实桌面的结果需看图层或属性回读，不以模拟测试替代。

`npm run verify` 还会用[本地参数清单](docs/tool-contract.json)核对桌面适配器和 stdio 服务实际注册的工具。registered 统计同名工具，matchingTopLevel 只检查顶层字段是否齐全、是否额外要求必填项。needsAdapter 列出需要转换的参数，neither 列出两端均缺失的工具。核对过程无需运行 Paper，不检查嵌套字段、参数取值或实际编辑效果。实际能力见[逐项记录](docs/COVERAGE.md)。

PAPER_LOCAL_DB 可指定本地数据库。PAPER_EXPORT_DIR 可指定导出目录，默认为项目下的 exports。导出使用随机文件名避免覆盖文件。
