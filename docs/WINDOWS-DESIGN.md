# Windows 桌面客户端测试

普通 MCP 客户端可单独启动 windows-design-server.mjs。服务通过 .NET 的 Windows UI Automation 按需检查当前 Paper 设计窗口，不需要 Codex 电脑操作宿主、官方 MCP、剪贴板或网络监听。只支持 x64 Windows，目标程序路径为 %ProgramFiles%\Paper\Paper.exe，需使用英文界面。

**实验状态**　已在 Windows 版 Paper 0.5.20 的真实窗口通过 stdio 核对两个已打开的文件。测试页面的辅助功能树提供了 5 个画布根和 23 个元素，可直接查询各根的子元素。侧栏只提供平铺标签，仍无法可靠地把选区绑定到画布子树。写入和云端保存仍未实测。

## 后台只读测试

此入口仅在源码仓库中提供，不会给默认 npm 包增加 Windows 依赖。先运行 `npm run build:windows-design`。用下面的命令对当前打开的 Paper 文件做只读测试。

~~~powershell
$env:PAPER_DESKTOP_TEST = '1'
node --test tests/windows-background.test.mjs
~~~

MCP 客户端可使用 `node windows-design-server.mjs --background-read`。此参数必须单独使用，不能启用样式或文字写入。无需切换焦点或切换文件。最小化时能否读取取决于系统是否继续提供文档控件。

- list_resources 仅列出本机 Paper 窗口已加载的设计标签页，顺序来自客户端。无法查询云端目录或归档。
- get_basic_info 和 get_selection 默认读取窗口标题唯一匹配的设计文档。传入 list_resources 返回的 fileId 可读取其他已加载文件。只允许一个 Paper 主窗口，文件匹配不唯一时拒绝读取。
- find_nodes 可用 namePattern 查询当前侧栏。get_node_info 使用同一文件的临时图层引用。窗口、选区或图层变化、跨文件查询或超过 45 秒后需要重新查询。
- 客户端只有平铺标签时，侧栏引用不能用于查询层级。侧栏返回零行也无法证明文件为空。

### 读取选中实例

在真实客户端用 get_selection 读取选中的 PageCount 实例后，可将 nodeIds 传给 get_node_info 和 get_computed_styles。实例标题取自属性面板中 Detach instance 前的标签。若侧栏没有选中标记，只有标题在侧栏中唯一匹配时才补充 name。instanceLabel 不代表组件定义 ID。

面板的 Fit 映射为 fit-content。Flex 方向来自行和列按钮的开关状态，方向不明确时省略。get_jsx 和 export_jsx 可保留这些样式。通过选区引用默认只导出单个元素。

### 从选区查找画布子树

后台只读模式下，get_selection 可能返回 `canvasCandidate`。在侧栏没有明确选中树项时，可直接把选区的 `nodeIds` 传给 get_children 或 get_tree_summary。结果会同时标明原来的 selectionId 和候选画布根的引用。用 `canvasCandidate.nodeId` 调用 get_jsx 可导出候选子树的文字和估算布局。

服务根据画布原点、显示缩放、窗口 DPI 和面板 X/Y 查找唯一匹配的根，再核对两个轴的尺寸。对于 Fit 轴，使用 Flex 直接子元素的外沿核对两侧内边距。位置与尺寸允许 1.5 屏幕像素的舍入误差。存在重叠候选、缺少依据或快照变化时不沿用匹配。

**限制**　嵌套元素的坐标可能相对父级，几何匹配仍可能误判。`identityVerified: false` 表示未取得 Paper 内部节点身份。该候选只能读取，不能用来定位写入。

### 一起导出选区样式和候选子树

当 get_selection 返回 canvasCandidate 时，向 get_jsx 或 export_jsx 传入同一文件的 `fileId`、`nodeId: selection.nodeIds[0]` 和 `includeCanvasCandidate: true`。服务会重新核对选区和画布快照。若候选变化，请重新读取选区。结果中保留 canvasCandidate 供核对。

默认按测量值固定根尺寸，子元素使用绝对定位，适合复现当前布局。设置 `estimateLayout: false` 可保留根的 Fit 与 Flex 布局，由浏览器排列内容。两种方式都只合并根的面板样式，不恢复子元素填充、图片原件或组件定义。

### 节点截图（实验）

后台只读服务的 get_screenshot 接受 fileId、nodeId、可选的 scale 和 region。使用 wc1 画布引用，或有 canvasCandidate 的 wd1 选区引用。region 的 x、y、width、height 按 1 倍尺寸相对节点左上角计算。scale 支持 0.5 到 2，默认 1。返回 MCP PNG 图片和尺寸说明。

仅对当前活动的 Paper 标签页取图。原生适配器用 PrintWindow 读取已核实的 Paper 窗口，在进程内裁出节点，随后复核画布。窗口最小化、节点超出窗口、快照变化或全黑图像都会导致失败。不会恢复窗口、读取桌面或改用剪贴板。截图可能包含 Paper 自身的浮层、选框和重叠元素。缩放只能重新采样已有像素，不能恢复原始素材。

适配器在截图时使用物理像素坐标，避免 Windows 显示缩放改变裁剪位置。若完整内容渲染失败或目标区域全黑，会在同一个窗口重试一次普通客户区渲染。两个结果都不可用时拒绝返回图片，这也会拒绝纯黑节点。

运行 `npm run test:windows-capture` 可用独立进程创建的屏幕外测试窗口验证取图。测试逐一核对 20 × 12 区域的 240 个像素，并检查越界拒绝、区域裁剪和缩放。已在本机通过，尚未验证可见 Paper 窗口能否返回有效图像。

### 直接读取画布子树

后台只读模式会从 Paper 的 `paper-camera` 容器读取系统辅助功能树。调用 get_basic_info 检查 canvasAvailable，使用 canvasRoots 返回的引用调用 get_children、get_tree_summary 和 get_node_info。find_nodes 支持按 textValue 搜索文字片段，也可用 nodeId 限定子树。文字可能被拆成多段，图片不包含原始文件。首次最多返回 100 个根，单次树查询最多返回 500 个元素。

这些引用只在当前服务内有效。每次查询重新核对文件、页面、窗口会话和整棵画布树。内容或层级发生变化、超过 45 秒后需重新读取。系统分组可能包含布局包装层，不能用作 Paper 内部节点 ID，也不能按顺序与侧栏名称配对。画布引用只读。

在 Windows 版 Paper 0.5.20 的 Welcome to Paper 样例中，实测 8 个画布根、378 个辅助功能元素和 135 个文字片段。get_children 与深度 2 的 get_tree_summary 在第一层返回相同的子项引用。

### 桌面排版与 JSX

- get_basic_info 返回画布文字使用的 fontFamilies。get_font_family_info 分别报告客户端观察到的字体和字重、系统本地字体文件。客户端可以使用系统字体目录中没有的字体。
- get_computed_styles 支持画布引用。只有系统文字范围与片段内容一致时才读取字体、字号、字重、斜体和颜色。字号从系统提供的点数换算到 CSS 像素。screenBounds 是屏幕像素范围，受缩放、窗口位置和裁剪影响。缺少数据时不会用它填充设计宽高。
- find_nodes 支持用 textValue 和 filters 组合搜索，同一文字片段必须满足所有条件。可用 nodeId 限定子树。
- get_jsx 和 export_jsx 接受一个画布引用，导出辅助功能树结构、正文和已观察到的排版。图片只保留占位，同时列入 omittedAssetNodes。背景填充和组件定义尚未获得。

### 相对布局

当窗口 DPI 和工具栏缩放百分比均可核对时，canvasScale 返回估算比例，estimatedBounds 给出相对父级的位置和尺寸。根元素只报告尺寸。get_jsx 和 export_jsx 默认按此比例导出绝对定位，传 estimateLayout 为 false 可只导出结构与排版。layout.mode 为 estimated 表示用了估算，layout.unmeasuredNodeIds 列出缺少有效范围的元素。缩放信息缺失或有歧义时只导出结构和排版。

屏幕测量会受裁剪和缩放百分比取整影响。它无法还原画布原始坐标、Flex 约束、旋转或自动布局。实测比较的是导出后按相同比例渲染的元素边界，不衡量字体外观和图像相似度。

在上面的样例中，359 个元素提供了屏幕范围，135 个文字片段提供了排版数据。首个分组导出的 React 组件包含 51 个元素，已通过 JSX 语法解析。此次读取没有修改设计。

## 启动

在项目目录安装依赖后，用支持 .NET 8 Windows Desktop 的 SDK 编译。

~~~powershell
npm run build:windows-design
npm run build:windows-text
npm run test:windows-design
node --test tests/windows-design.test.mjs tests/windows-text.test.mjs
~~~

只读配置示例。项目移动后更新文件路径。

~~~toml
[mcp_servers.paper_design_local]
command = "node"
args = ["C:/projects/paper-local-mcp/windows-design-server.mjs"]
~~~

| 启动参数 | 可用工具 |
|---|---|
| 默认 | get_basic_info、get_selection、get_node_info、get_computed_styles、find_nodes、get_children、get_tree_summary、get_jsx、export_jsx、desktop_import |
| 追加 --allow-styles | 增加 update_styles，可修改选区尺寸、透明度、纯色填充、字号、行高、圆角和 Flex 间距 |
| 追加 --read-text | 可读全选的单行纯文字，不注册文字修改工具 |
| 追加 --windows-text | 支持读取全选的单行纯文字，并注册 set_text_content |

两个文字参数只选一个，都需要编译 windows-text。样式写入单独启用。启动不会读取窗口。服务不会切换窗口或自动选择图层。除后台只读模式外，调用期间 Paper 需在前台且焦点在目标设计内。客户端抢焦点会导致核验失败。默认的 server.mjs 和其他 MCP 配置不受影响。

## 读取层级

get_basic_info 和 get_selection 返回 visibleLayers，最多显示 100 行。wr1 引用仅可读取，45 秒后过期。hierarchySource 为 UIA TreeItem 时，get_children 返回可见的直接子层，get_tree_summary 的 depth 可传 0 到 10。空列表不保证图层没有折叠内容。find_nodes 可传 wr1 引用限制搜索范围。

若 hierarchySource 为 unknown，Windows 只提供了平面列表。此时用[桌面检查记录](DESKTOP.md#在普通-mcp-客户端查询和准备修改)查询层级。

1. 用桌面适配器完成 inspect_subtree，取出 inspectionPacket。保持同一页、可见图层和展开状态。
2. 在 Windows 服务调用 desktop_import，传入 packet。成功后取得 fileId、inspectionId 和 rootNodeId。
3. 将前两项和 nodeIds 数组传给 get_children 或 get_tree_summary。多层导出用 get_jsx 或 export_jsx，传单个 nodeId。使用检查记录原有的 ui1 引用。get_basic_info、get_node_info、get_computed_styles、find_nodes 也接受 inspectionId。

每次读取都重新核对当前文件、页面、可见图层的名称、类型和顺序。visibleLayoutMatched 仅表示列表一致。层级、正文和样式来自历史检查，不代表当前内容。导入不会产生写入权限。新记录替换上一份。

## 选区导出

调用 get_selection 后，取返回的 fileId 和 nodeIds 中的单个引用作为 nodeId。用 get_jsx 读取 JSX，或用 export_jsx 返回默认导出的 React 函数组件。两者都支持 styles 设为 inline 或 tailwind。get_jsx 可传 includeRootPositioning=true，仅当属性面板同时提供 X、Y 数值时可用。

只导出当前选区的一层。未检查子层、字体族、图片和组件定义。普通选区缺少文字正文时，get_jsx 会列出 missingText，export_jsx 会停止。若要导出文字，用 --read-text 启动，进入编辑状态全选一行，再调用 get_selection 并传 textEditor=true。确认文字和属性属于同一窗口、进程、文档、页面、选区和编辑框后，才能同时导出样式和正文，也可用 find_nodes 联合查询 textValue 和 filters。无法绑定属性时仅导出已核对的正文，inspectorVerified 为 false。

## 查找节点

在后台只读模式中，可以把 get_selection 的 `nodeIds[0]` 直接传给 find_nodes 的 `nodeId`。用 `textValue: "*"` 查找选区候选子树里的所有文字片段，也可同时传入字体、字号或颜色过滤条件。所有条件必须命中同一个片段。响应中的 selectionId 和 canvasCandidate 记录本次查询范围。候选不唯一或已经变化时查询会失败，不会扩大到整个页面。

同时传入 nodeId 和 pageId 时，find_nodes 优先使用 nodeId。引用仍需匹配文件和原始页面快照。对于已经关联画布候选的选区，get_node_info、get_computed_styles 和导出操作也会重新核对画布。发现变化后需要重新调用 get_selection。

新选区会取得一批新的画布引用，最长有效 45 秒。画布快照相同时，服务也保留上一批引用直到原定过期时间。一次批量读取请使用同一批引用。切换页面、改变画布或再次更换引用批次可能使旧引用提前失效。

find_nodes 的 namePattern 用 * 匹配可见图层名。结果最多返回 100 行，wr1 引用可供 get_node_info 批量查看。filters 对当前选区的可见属性做联合匹配，返回的 wd1 引用可交给 update_styles。用 textEditor 全选后，textValue 可查已核对的正文。三类结果都不代表全文件搜索，名称不能代替正文。

## 样式

在 `--background-read` 中，可向 get_selection 传入 `{"previewStyles":{"left":374,"top":"-88px","opacity":0.95}}`。返回的 stylePreview.changes 列出原值、目标值和是否相同。服务核对系统报告的控件可编辑状态，以及原生适配器和 JavaScript 解析器是否定位到同一字段。预览不会发出输入，也无法确认 Paper 会接受或保存修改。此模式不注册 update_styles。

在 `--allow-styles` 中，update_styles 支持用 left、top 设置面板的 X、Y。坐标允许 -100000 到 100000 像素，最多六位小数。需要同时识别连续的 X、Y 输入组。坐标沿用面板的参考系，嵌套图层可能相对父级定位。此操作不会改变父级或图层顺序。

现有 Flex 容器可用 `flexDirection` 设置 `row` 或 `column`。用 `overflow: "hidden"` 开启 Clip content，`overflow: "visible"` 关闭。只有客户端报告明确的开关状态时才允许操作。已达到目标状态时不重复切换。若修改方向引起其他面板字段变化，服务会停止并提示核对，已执行的操作可能保留。

真实 Paper 选区已验证只读预览 `{"previewStyles":{"flexDirection":"column","overflow":"hidden"}}`。独立进程的 WPF 测试窗口已验证切换、重复拒绝和恢复。尚未验证实际 Paper 文件的布局修改与保存。

坐标修改通过面板回读后，可查看 `completed[].positionEvidence`。服务对照修改前后的画布原点、缩放、元素层级和同一候选根的屏幕位移。只有位移方向、幅度和另一轴位置均符合预期时才返回 `single-match`。若输入框已变但没有测出位移，会返回 `no-measurable-change`。这些观测不能确认永久节点身份或保存状态。

运行 `npm run test:windows-controls` 可验证原生写入。独立 WPF 测试进程创建三个输入框，测试通过与桌面适配器相同的字段解析和写入代码修改 Y 坐标，再从控件所属进程核对并恢复原值。另有五项拒绝测试，覆盖错选控件、超时、只读、最终检查失败及原值过期。测试窗口不连接 Paper，无法验证 Paper 是否接受修改。

1. 在测试稿选中单个普通图层，展开页面、图层列表和 Design 属性面板，关闭菜单和输入框。用 get_selection 取得 fileId 和 nodeIds。没有有效引用时检查面板、焦点和是否混选。
2. 用同一组 fileId 和 nodeIds 调用 get_node_info 或 get_computed_styles。宽高返回像素值，CSS 透明度为 0 到 1。
3. 启用样式写入后，可按下例预览。实际调用需换成本次返回的引用。确认后去掉 prepareOnly 再调用。每次仅针对一个选区。一次可传多项样式。所有字段先预检，逐项写入并复读。若中途停止，已修改的字段不会回滚，检查 completed 和 pending。

~~~json
{
  "fileId": "<fileId>",
  "updates": [{"nodeIds": ["<wd1 引用>"], "styles": {"width": 168}}],
  "prepareOnly": true
}
~~~

只接受面板中可核对的可编辑字段。颜色使用 color 或 backgroundColor，允许十六进制、rgb 和 rgba。宽高范围为 1 到 8192 像素，透明度按百分比取整。发送前再次检查进程、窗口、文件、页面、选区地址、焦点和可见控件。重新读取文件信息或选区会使旧引用失效。引用最长有效 45 秒，写入尝试只使用一次。

**风险**　同一地址可能对应多个图层。界面核对无法证明节点身份或完全排除同属性多选。操作可能改变多个对象。verified 只说明回读的属性控件值符合预期，persisted 为 false 表示未确认保存。若 stopped 为 true，先检查画布，不要自动重试。重新选择后再确认结果。

宽高修改通过面板回读后，查看 `completed[].resizeEvidence`。服务按相同的辅助功能元素标识、层级、缩放和 DPI 比较修改前后的屏幕尺寸。`single-match` 表示只有一个可见元素符合预期变化，无法证明它就是选中的 Paper 节点。`ambiguous` 表示多个候选，`no-measurable-change` 表示未测出变化，例如缩小画布后 1 像素的修改可能被取整。其余结果表示没有匹配、数据不足或两次快照不可比。该检查不触发重试，也不确认保存状态。

成功修改后，若选区和焦点仍能核实，返回的 selection 包含最新 styles 和新的 nodeIds。用新引用继续查询或修改，旧引用已失效。缺少 selection 时需重新读取选区。

## 文字

进入文字编辑并全选一行纯文字后，用 get_selection 传 textEditor=true。把返回的 wt1 引用交给 get_node_info、get_jsx 或 set_text_content。切换回普通选区会让文字引用失效。具体格式与限制见 [Windows 文字实验](WINDOWS-TEXT.md)。
