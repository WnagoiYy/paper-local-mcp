# 独立路径与官方 49 项工具对照

另有独立的 [Windows 前台设计服务](WINDOWS-DESIGN.md)，默认提供 9 个同名读取入口及 desktop_import，开启样式和文字写入后共 12 个工具。已验证原生编译、stdio 工具发现、真实侧栏行回放、模拟读写与分层导出。实测侧栏没有 TreeItem，实时父子关系仍不可用。该服务与下面统计的默认 stdio、电脑操作宿主分开，不额外计入实测数。

桌面适配器的工具需要在 Codex 电脑操作宿主内调用。普通 stdio 服务另有一套本地草稿和快照工具。同名工具可能作用于不同数据。可在项目目录运行 `npm run verify` 参照[接口清单](tool-contract.json)分别核对两个入口。清单中的问号表示可选参数，只记录顶层字段。

[Windows 前台文字实验](WINDOWS-TEXT.md) 为 get_selection、get_node_info、get_jsx 和 set_text_content 提供可选的单行文字路径。独立宿主可将其接入多层 set_text_content 流程。新增中文和表情只在模拟画布验证，不增加下面的实测数。

[Paper 官方说明](https://paper.design/docs/mcp) 确认支持文件读写。本次可见的 49 个工具中没有订阅全文件节点变更的工具。这个结论只涉及已公开的工具接口，不能据此判断编辑器内部的同步机制。独立服务按需读取，不要求持续监听。

桌面适配器已注册全部 49 个同名入口。核对依据是当前会话公布的工具定义，未向 Paper MCP 发请求。34 项有部分桌面实测，5 项仅做到桌面预检，2 项仅验证了评论筛选和空列表，4 项仅模拟，1 项仅能从实例重建组件，1 项仅支持本地工作标记，1 项为独立指南，1 项仅支持本地组件关联。桌面实测包含由电脑操作工具直接完成的步骤，不代表实现了全部官方参数。草稿数据和真实文档互不自动同步。未在真实 Paper 上验证的浏览器扩展和模拟点击不计入桌面实测。

同一批可见图层可以先用 [inspect_subtree](DESKTOP.md#按需读取已有画板) 按需读取。get_node_info、get_children、get_computed_styles、get_tree_summary、find_nodes、get_jsx 和 export_jsx 都能显式查询该次历史记录。下表的时限适用于当前窗口的查询。

普通 stdio 客户端已在真实测试页导入“序号 · 01”和子层“01”。以上 7 个工具和 get_basic_info 均返回结果。节点、样式、树摘要和 JSX 的合并校验值与原桌面检查一致。update_styles 预览交回原桌面会话后，颜色由 #000000 改成 #253522，重新检查后恢复 #000000。set_text_content 的跨会话流程只实测了预览，正文冲突中止已在模拟窗口验证。以上均复用已有功能，不重复计入覆盖项。

对测试页“分页”分支的三行检查结果，普通 stdio 客户端与桌面端分别生成 rename_nodes、duplicate_nodes、move_nodes 和 delete_nodes 的计划。四份计划逐项校验一致，均在执行前取消。

| 官方名称 | 验证范围 | 具体能力与限制 |
|---|---|---|
| `archive_resources` | 桌面预检 | 实测通过最近文件卡片定位归档命令，核对名称后取消。单项提交、原列表移除与归档列表匹配仅模拟，无法确认云端归档 |
| `arrange_pages` | 桌面实测 | 接受 fileId 和完整页面 ID 顺序。四页文件中实测测试页从第 4 位移至第 2 位再恢复，核对页序、ID 和当前页。每次拖动需要查看截图。多次连续拖动仅在模拟窗口验证。暂不支持分隔线、重名和部分可见列表 |
| `create_artboard` | 桌面实测 | fileId、当前 pageId、name 和 styles 创建原生 Flex 画板。实测中文名、固定宽高、底色、圆角、间距、内边距，返回的 nodeId 可继续读写属性。按截图选空位并核对方向，需逐步 continue_artboard。暂不支持自动避让、任意 CSS 或图片生成 |
| `create_file` | 桌面预检 | 在团队 Files 核对团队、按钮和名称并生成计划。新建、命名、复制仅模拟。未支持指定父文件夹 |
| `create_folder` | 桌面预检 | 在团队 Files 核对团队、按钮和名称并生成计划。创建及识别结果卡片仅模拟，无法确认永久文件夹 ID |
| `create_page` | 桌面实测 | 已在 Pages 新建一个原生页面，回读新页面地址与名称框。新增 fileId、可选 name 和 icon 的组合流程仅模拟验证，包括使用默认页名和拒绝重复地址 |
| `create_tokens` | 桌面实测 | 旧入口在 Theme 创建过一个原生 Color 变量。新入口按 fileId 和 tokens 核对团队文件中的颜色菜单后取消。批量新建、填值和重开核验仅模拟 |
| `delete_nodes` | 桌面预检 | 在测试页创建并单独命名副本，读取节点后核对到最终确认步骤，取消后未发出删除按键。模拟测试覆盖同名层、父子重叠、选区变化和删除后仍显示的行。无法确认组件覆盖。草稿可直接删除 |
| `duplicate_nodes` | 桌面实测 | fileId 和 nodes 批量生成同父层副本，返回新引用、原件更新后的引用及部分 descendantIdMap。实测从同一实例复制两份，并在另一轮通过映射定位副本内的“7”。跨父层放置、所有隐藏后代和自动避让尚未实现 |
| `export` | 桌面实测 | 按 fileId、pageId 和 nodes 从现有 2 倍 PNG 预设一次导出，生成 80×80 和 40×40 PNG 及 28×28 JPG。选区还实测原生 PDF。可见行扫描仅模拟。原生 JPG、WebP、AVIF 仅核对菜单。无视频、SVG 或自动修改预设 |
| `export_combined_pdf` | 桌面实测 | 按 fileId 和 nodeIds 重新导出两个节点，按面板 Y 再 X 排序，文件重读确认左右顺序和页面尺寸。需同页、有相同坐标系的可见位置及已有 PNG、JPG 或 PDF 预设。旧入口允许按指定顺序合并历史输出 |
| `export_jsx` | 桌面实测 | 用 fileId、nodeId 和 styles 生成默认导出的 React 模块，保留已核对的层级和文字。PageCount 的内联与 Tailwind 样例通过 React 渲染。嵌套组件复用、覆盖展开和着色器仅在模拟数据上测试。PDF 仍可用于扁平文字重建 |
| `export_jsx_component` | 桌面实测 | 用 fileId 和本地 componentId 核对组件库与无覆盖实例，PageCount 的结果与节点导出一致。也保留选区导出。本地关联可决定具名或默认导出，无法恢复 Paper 主组件源码、参数、原生链接和行为 |
| `find_nodes` | 桌面实测 | 已实测按正文、字体族和字重组合查找。同名图层中查询已核对的正文、字号和颜色，按组件引用、背景色与圆角查找实例。仅当前可见行，检查结果保留 45 秒。草稿另支持离线计算样式和变量匹配 |
| `finish_working_on_nodes` | 仅本地工作标记 | 桌面会话按 fileId 和可选 nodeIds 清除自己的工作标记。仅同一宿主可见，经模拟窗口验证。stdio 草稿返回 HTML。不会在原生画布生成或清除协作标记 |
| `get_basic_info` | 桌面实测 | 可见页名、文字和属性，切页并核对地址后补充 pageId。实测四页排序后仍保留 ID。Components 标签下可见组件名和数量。不含完整文件对象 |
| `get_children` | 桌面实测 | 按行查询，或传 fileId 和最多 50 个本地父层引用。仅列已通过“选择父级”确认的直接子层，complete 固定为 false |
| `get_comment_thread` | 仅模拟 | 先按截图核对一段评论侧栏内容，绑定临时 ct1. 引用，再按文件、页面、筛选和行内容复核。只返回可见文本和可推断的状态。无法确认完整回复、附件、反应与固定节点 |
| `get_computed_styles` | 桌面实测 | 已确认的文字层可按最新截图记录字体名和字形，注明视觉核对来源。fileId 和 nodeIds 可批量查询最多 100 个近期核对的节点。按属性面板换算有限 CSS。草稿用 Edge 单独计算 |
| `get_fill_image` | 桌面实测 | 通过 Fill 面板直接读取 2048 × 512 WebP 和 1638 × 1636 PNG 原图，并在 stdio 中生成 JPEG 预览。新增 fileId 与 nodeId 组合校验仅模拟。要求单张公开图片，不支持登录、重定向、SVG 或任意内部节点 ID |
| `get_font_family_info` | 桌面实测 | 传 fileId、familyNames 批量查询本地字体记录、字重分组、可变轴和命名样式。不传参数读取已打开的 Font style 菜单。不能确认文件用过的所有字体、当前字重或 Google Fonts 可用性 |
| `get_guide` | 独立指南 | 桌面和 stdio 均支持 9 个独立主题及 StaticMeshGradient 子主题。状态栏、组件和静态渐变示例通过桌面解析预检，状态栏另在本地草稿中实际写入。未读取官方指南正文 |
| `get_jsx` | 桌面实测 | 从选区或已核对子树生成 JSX。支持本地 nodeId、expandInstances、styles 和 includeRootPositioning。PageCount 内联结果通过创建预检。可从无覆盖实例生成组件导入语句，未获得主组件定义和参数 |
| `get_jsx_component` | 仅实例重建 | 用本地组件引用核对 PageCount 实例，生成保留图层名的静态 JSX，两个节点通过创建预检。可回读本地关联，无法取得主组件源码、参数、原始元素 ID 或原生链接 |
| `get_node_info` | 桌面实测 | 按 fileId 和 nodeIds 读取最多 100 个近期核对的节点。切页重连后成功重新定位两个同名 Frame。无法直接查询任意内部 ID |
| `get_screenshot` | 桌面实测 | 支持 fileId、nodeId、scale 和 region。实测直接从已核对的 PageCount 选区导出 2 倍 PNG，返回 1 倍图、半倍预览和局部图。要求已有单个 PNG 或 JPG 预设，原图留在下载目录。JPG 仅模拟验证 |
| `get_selection` | 桌面实测 | 选中对象属性可读，地址后缀有延迟，不作为稳定 ID |
| `get_tokens` | 桌面实测 | 从 Design 按 fileId、类型和变量名进入 Theme，逐行核对颜色并返回 Design。实测 CSS 与 Tailwind 输出。多行和透明度换算仅模拟，不能读取其他类型的值 |
| `get_tree_summary` | 桌面实测 | 可传最多 20 个根和 depth，按已核对关系生成缩进摘要。另支持单个分支及按层级批量展开，实测两个分支新增 5 行。未呈现和未核对部分会缺失 |
| `list_comment_thread_authors` | 仅筛选实测 | 按 fileId 打开作者菜单、排除 Anyone 并恢复侧栏。真实结果为空。唯一作者的临时引用及重名拒绝仅模拟。无真实用户 ID、发言统计或时间 |
| `list_comment_threads` | 仅筛选实测 | 按 fileId、pageId、搜索词与排序进行跨页查询并恢复原始筛选和画布。非空项只提供行级分页与预览。不能可靠分组、判断已解决状态或筛选参与者和固定节点 |
| `list_resources` | 桌面实测 | 已核对的打开文件、最近文件网格和列表、Scratchpad、搜索浮层、Files 和 Archive 空状态。支持可见名称过滤和数量上限。不能按文件夹 ID 遍历或保证完整 |
| `move_nodes` | 桌面实测 | 支持 before、after、同父层 parentId 和 index。同一批将“分页”内的“1”移到索引 1 再移回 0，越过展开的 Frame 和子层“2”，横坐标 20 → 77 → 20，原列表顺序恢复。末尾追加和越界收缩仅在已知末尾时可用，未实测跨父层或页面根层 |
| `move_resources` | 仅模拟 | 只接受团队 Files 中一个可见项目和同级目标文件夹。模拟验证菜单、确认及源行移除。实测最近文件的 Move to… 仅为静态文字。未验证真实移动或目标文件夹内容 |
| `open_file` | 桌面实测 | 从 Recents 双击卡片或按已核对的文件网址激活原标签，核对文件 ID、页面和选区。无法按任意 ID 打开未观察的云文件 |
| `rename_nodes` | 桌面实测 | 传 fileId 和 updates，逐个检查名称框、填写并重开验证，返回更新后的本地引用。实测同名副本分别改为“临时页码甲”和“临时页码乙”。名称按 50 个 Unicode 码点截断，非原子提交 |
| `rename_resource` | 桌面预检 | 用临时卡片引用和当前文件 ID 分别打开改名框、核对旧名并取消。同名操作直接返回。写入与提交仅模拟 |
| `reset_overrides` | 桌面实测 | 已实测单实例清除测试填充和子层文字覆盖。按 fileId、nodeIds 批量核对两个无覆盖实例，均正确跳过，随后用相同 ID 读回。含实际清除的批量操作仅模拟验证。不支持单独重置子层或插槽 |
| `set_comment_thread_status` | 仅模拟 | 使用 ct1. 引用预览。仅在侧栏有唯一具名状态按钮且无输入框时单独确认。按钮名称取自模拟数据，尚未核实真实界面。未更改真实评论 |
| `set_component_link` | 仅本地组件关联 | 验证本地静态组件与调用示例后，可以关联、读取、导出引用或清除。未写入 Paper 的组件定义 |
| `set_text_content` | 桌面实测 | 用 fileId 和 updates 更新多层，实测自动改名、重排后读回、整段颜色、字号、行高、字距、下划线、多行英文和保留中文改多处数字。另在同一文字层给“日出”改色、给“云海”加下划线，重连后逐段读取与导出。需逐步执行。分段字号未实测，已在桌面重连后将三行改为两行并逐行复核缩进，新增汉字仅在离线网页通过 |
| `set_tokens` | 桌面实测 | 旧入口已实测修改并恢复原生颜色值。新入口实测读取现值、同值跳过并恢复 Design。批量改名、改色、单独调整透明度、提交和重开核对仅模拟。不支持删除或别名 |
| `unarchive_resources` | 仅模拟 | 测试了单项恢复、确认参数及两侧列表对照。实际归档列表为空，未确认恢复命令或真实结果 |
| `update_pages` | 桌面实测 | 支持 fileId 和 updates 数组。实测两页请求，一页保持原名，一页改中文名并恢复默认图标。实测设置纸团图标再打开菜单核对。菜单能辨认默认项和 17 个图标，未逐个写入。多页同时改值仅模拟验证 |
| `update_props` | 桌面实测 | 支持 fileId 和 updates。实测对同一 StaticMeshGradient 连续修改混色和旋转，跳过相同值，重选后用 JSX 核对。已验证单个不透明前景色。多节点批量仅模拟验证。按字段提交，不能原子提交、恢复默认值或改普通组件参数 |
| `update_styles` | 桌面实测 | 已实测 Microsoft YaHei 粗体和 Inter 半粗斜体、实例背景和圆角、同名副本分别改色、画框填充透明度和 Multiply 与 Normal 切换。支持 fileId 和 updates，改后可用同一引用读回新值。每批最多 100 个字段，需逐步 continue_styles，中断会保留已提交的修改。仅支持部分 CSS |
| `write_html` | 桌面实测 | insert 新建单层富文本，insert-children 向指定画板添加文字 42 并核对父级。已验证背景色、圆角和内边距。replace 在真机完成两节点替换预检和原分支复查。执行替换、删除后回读和可选的单行中文插入仅模拟 |
| `write_jsx` | 桌面实测 | 已创建微软雅黑粗体 78、带缩进的三行正文、嵌套 Flex、同级 Fragment、单个富文本层、PageCount 实例和 StaticMeshGradient。需逐步 continue_insert 并选点。replace 真机验证到 stdio 预览和桌面复查，实际替换和可选的单行中文新建仅模拟。暂不支持普通实例参数、插槽、任意标记或顶层替换 |
| `write_jsx_component` | 桌面实测 | 单个静态无参 JSX 函数通过画框转为原生组件，保留一个实例。fileId 与 jsx 入口已实测箭头函数预检、查库和回到 Design。中文输入、转换后返回 instanceJsx、单独确认移除新实例并复查组件库仅模拟。不能更新已有主组件、写入参数或链接 |
