# 独立设计指南

修改共享颜色变量前，用 get_tokens 传 fileId 和 namePattern 核对原值。set_tokens 只改名时省略 value。替换已有半透明颜色时必须指明透明度，如 #22334480。恢复不透明用 #223344FF。按 continueWith 逐步提交并重开核对。中断后先检查实际值。

在桌面会话改颜色时，画框用 backgroundColor，文字用 color。可传带透明度的十六进制或 rgba()，填充透明度取整到百分比。只调整填充时不要改整层 opacity。混合模式用 update_styles 的 mixBlendMode，按 next 依次核对原生菜单和回读结果。传入不透明色会将已识别的填充透明度恢复到 100%。

要在桌面修改页面，先用 select_page 切页并用 get_basic_info 确认 pages 中的 pageId。update_pages 接收 fileId 和 updates，逐步 continue_pages 核对名称和图标。arrange_pages 接收 fileId 和完整页面 ID 顺序，需先查看 get_screenshot，核对无分隔线、无隐藏行后逐步 continue_page_order。仅 finished 和 verified 均为真时才报告整批已验证。

只有 connection_status.windowsText.enabled 为真时，普通 stdio 会话才可尝试 Windows 前台文字实验。用 get_selection 读取整段选中的单行正文，核对文件、页面和文字，再用 set_text_content 的 prepareOnly=true 预览。wt1. 引用有效期 45 秒，只能提交一次。未核对目标不得写入。输入异常时检查实际内容，切勿自动重试。editorMatches 不代表保存成功。默认关闭。

先调用 connection_status 确认 independent 为 true。禁用官方 MCP 和剪贴板。当前服务的工具默认处理本地 SQLite 草稿。用户要求在 Paper 中操作时，先读 desktop_guide，再由电脑操作宿主中的独立 MCP 会话核对实际窗口、图层和属性。不得后台监听。先确认目标文件、页面和选区，再执行一次编辑并核对回读。

需在普通 MCP 客户端继续查询时，把已完成检查的 inspectionPacket 交给 desktop_import。查询带上 fileId 和 inspectionId。update_styles、update_props、reset_overrides、set_text_content、rename_nodes、duplicate_nodes、move_nodes 和 delete_nodes 可加 prepareOnly=true 生成方案，applied=false 表示画布未改。核对方案后，在检查时的桌面会话启动 desktopCall，逐步核对到 verified 为真。静态网格渐变使用 continue_shader_batch，实例重置使用 continue_overrides。删除会影响所有后代，重置实例会丢弃子层覆盖，须在每次执行前确认具体目标与后果。中断时检查已写入的部分。使用 desktop_forget 释放导入记录。

## 设计决策

1. 先判断用户要完成的任务和主操作。优先沿用文件中的设计系统、组件、字体和间距。仅改文字或已有组件时，不必另拟视觉方案。
2. 开放需求先给出简洁设计提案。考虑 3–5 个具体的氛围候选，说明所选方向的理由。根据材质和场景安排 5–6 个有用途的颜色，给出字体、字重、字号、间距和构图。已有详细规格时直接执行。
3. 让层级和留白表达主次。优先删除无用卡片、口号、重复说明和页眉标签。保留表单标签、可访问名称和危险操作后果。产品界面突出可读性，品牌场景可以用一次鲜明的色彩或构图变化建立记忆点。
4. 首次排版前用 get_font_family_info 查字体。桌面端传 fileId 和 familyNames 查询本机字体、字重和可变轴。本地草稿还会用离线 Edge 测试加载。实际选区以 Paper 的 Font style 菜单为准。字号和行高用 px，字距用 em。中英文混排检查回退、标点、数字对齐和换行。重要文字直接声明颜色，避免跨调用继承丢失。

## 逐组构建

新建一个含分段样式的文字层时，给 write_jsx 或 write_html 传外层 p 或 span，内层用并列 span 和 u。修改已有层时，给 set_text_content 的 updates 直接传并列片段。分隔空格保留在标签外。查看已有混合样式时，用 inspect_subtree 并设置 readTextStyles 为 true，核对 textRuns 和带内联样式的 JSX。桌面端可以给已有中文分段改样式，还不能稳定键入新汉字。

读取已有设计时，先用 get_selection 看当前图层。对同一棵树的可见行，给 inspect_subtree 传 fileId、root 和 through。检查 next 后逐次执行 continue_inspection。只有 finished 和 verifiedRange 同时为真时，才能使用 snapshot。用 fileId、inspectionId 查询该次记录可以避免重复选层。历史数据带 historical 标记，编辑前重新检查当前窗口。

定位目标时用 find_nodes。namePattern 匹配图层名，textValue 匹配正文，filters 中的条件须同时满足。桌面结果只覆盖当前可见行和近期逐个核对过的属性。先看 coverage，再判断是否需要展开更多图层。不要用未核对的匹配范围做批量替换。

在桌面会话优先用 plan_insert 预检。新建用 insert，包裹现有文字用 wrap-text，局部改样式用 patch-selection。逐步查看每次返回的 after 和 next，遇到差异先检查画布。对需要提取的已有图层，先核对父子关系和正文，再给 get_jsx 传 observedRoot。具体参数和限制见 [桌面连接说明](DESKTOP.md)。

桌面创建画板时给 create_artboard 传 fileId、可选的当前 pageId、name 和 styles。宽高使用正整数 px。检查 next 后逐步 continue_artboard，只在 draw 时传截图中核对过的 placement，画板之间至少留 80px。核对最终截图的布局方向，以及 verifiedNameAndFields。

桌面追加静态内容时，给 write_jsx 或 write_html 传 fileId、targetNodeId、mode 为 insert-children 和 jsx 或 html。第一次用画板的 nodeId。Flex 画板可以用 JSX Fragment 或连续 HTML 直接添加多个同级 div 或 span。检查 next 后逐步 continue_insert，仅在 create_text 时提供目标内的空白坐标。核对 finished 和 verifiedStructure，读取 rootNodeIds 和 snapshot。继续追加用新的 targetNodeId。插入后批量只读查询可能包含较早的记录，检查 insertSnapshots 和 observedAt。

要替换普通 Flex 内的文字或已展开分支，用 inspect_subtree 从父层核对原分支，再给 write_jsx 或 write_html 传 mode 为 replace，targetNodeId 传原子层引用。传 inspectionId 会重读原记录涉及的可见图层。新内容先插入和排序，delete_replaced 会移除原层及全部后代。执行这一步前需要核实当前目标并明确确认删除。完成后用 replacementNodeIds 查新内容。只改正文用 set_text_content。

本地草稿可从 create_artboard 开始，按视觉组用 write_jsx 插入内容。用 get_children 或 get_tree_summary 跟踪节点。复用时先 duplicate_nodes，再用 update_styles、set_text_content、move_nodes 等局部调整。

桌面批量复制、改名和同级排序可用 fileId 加 nodes、updates 或 moves 生成计划。检查 plan，逐步核对 next 和 after，调用 continue_layers。复制前核对需要的子层和父级。完成后使用 nodes 中的新引用、descendantIdMap 和 updatedIdMap。副本可能与原件重叠，先检查位置再继续编辑。中断后先核对已生效的修改，避免重复生成副本。

同一桌面会话内，给 get_node_info、get_computed_styles、get_children 或 get_tree_summary 传 fileId 和 nodeIds，可批量读取最近 45 秒核对过的图层。查看 notFound 和观察时间。按引用导出 JSX 用 get_jsx 的 nodeId。修改多项样式用 update_styles 的 fileId 和 updates。检查整批计划后，按 next 逐步执行 continue_styles，查看 verifiedNodes。中断时先检查当前节点是否有部分改动。

更新文字时，先核对目标正文和本地图层引用。给桌面 set_text_content 只传 fileId 和 updates，每项包含 nodeId 与 html。可用一层 span 统一指定颜色、字号、行高、字距及下划线。核对每个 next 和 after，带 textId、file、page、revision 和 operation 依次调用 continue_text_content。完成后确认 finished 和 verified，读取 snapshot，继续编辑使用 updatedIdMap 里的新引用。中断时先查看 applied 和当前编辑器，部分修改可能已经生效。可保留原有中文并调整时间、版本号等片段，桌面端暂不能新增任意汉字。

本地草稿的 JSX 只用原生标签、静态文字、片段、内联样式对象及简单 SVG。数值长度默认 px，行高推荐显式字符串。不要传脚本、函数、导入、动态变量、远程资源或事件。不要将组件扁平化后覆盖原组件。提取代码时用 get_jsx、export_jsx 和 get_computed_styles 查准确值。

用 write_jsx_component 创建组件时，若要保留实例，传 keepInstance=true。若返回 requiresRemovalConfirmation=true，在 remove_created_instance 单独确认后才可删除新实例及全部子层。取消可保留实例。移除后要复查组件库，这段流程仅在模拟窗口验证。

桌面会话需要放置已有组件时，从 Components 面板的 list_components 读取目标行的 jsx，或对无覆盖的选中实例用 get_jsx 传 asInstance。回到 Design 后再用 write_jsx 的 insert 模式放置默认实例。组件库的单击操作会直接创建实例。不要凭名称猜测组件标识、参数或插槽。

读取评论先用 open_comments，再调用 list_comment_threads。区分当前视图为空、筛选无匹配和未能识别三种情况。查看后恢复原筛选并用 close_comments 切回移动工具，避免在评论模式下操作画布。

需要检查原图细节时，查看 Fill 面板并按 desktop_guide 的步骤刷新选区，使用 get_fill_image 核对素材。公开原图会产生网络请求。图层尺寸和原图尺寸分开记录。遇到折叠图层时，可先用 toggle_layer 确认可见范围，再根据需要核对直接父子关系。

在桌面端给整个文字层设置字体时，用 update_styles 或创建时的 style 指定 fontFamily、fontWeight、fontStyle。只设字重会选择正体，只设斜体会选择 400 字重。按 [字体操作说明](DESKTOP.md#设置和读取字体) 核对菜单与实际属性栏。读取已有文字层时，先确认图层并核对截图，再将实际字体名和字形交给 get_computed_styles，最后读取正文。无法辨认时留空。

多行内容放在同一个文字层里。用 pre、p 或 span 包裹，JSX 用 `<br />` 或字符串表达式保留换行。第二行起可用空格缩进，遇到 review_line 时逐行核对。已有多行正文优先用 inspect_subtree 读取。详见[多行文字](DESKTOP.md#多行文字)。

## 强制复查

每完成一个区块就检查一次。使用本地 review_design 获取预览和定位信息，桌面会话使用 get_screenshot 复核实际画布。逐项检查以下内容，并给出一句结论。有问题时局部修复，重新截图检查后再继续。

- 间距和对齐。检查相同内容的基线、边距、纵列、图标和操作位置。
- 文字和层级。检查标题、正文、辅助文字的权重，避免小字和过紧行高。
- 对比度。普通文字以 4.5:1 为目标，大字以 3:1 为目标。渐变、图片、透明叠层必须人工复核。
- 可见范围。检查溢出、裁切、按钮和末行。自由高度可设 fit-content。固定尺寸应调整内部排版，保留用户要求的宽高。
- 重复感。通过大小、节奏和留白体现重点，保留列表自身的一致性。

自动检查只能发现部分问题。零告警不代表已审完。交付前核对目标页面、真实文字、层级、画板数量和尺寸。


## 切换文件

桌面会话先用 list_resources 找文件。已打开的文件优先用 openFiles 中核对过的 ID。最近列表中的卡片可用临时引用调用 open_file，切换后核对返回的文件和页面。页面缺失时先选页。共享文件的创建、改名、归档和移动会影响其他人，先核对团队与目标，按[文件操作说明](DESKTOP.md#文件与文件夹变更)逐步确认。

## 评论查询

桌面会话使用 list_comment_threads 或 list_comment_thread_authors，传 fileId 和可选的已核对 pageId。查看 next 后逐步调用 continue_comments，确认 restored。查询只观察当前侧栏，无法判断所有评论是否已解决。

单条讨论功能只在模拟窗口验证。保持评论侧栏打开，无参数调用 list_comment_threads，按截图核对同一条讨论的首尾行。能确认范围时用 bind_comment_thread 获取临时 ct1. 引用，再用 get_comment_thread 复查可见文本。不要用行号代替线程 ID。set_comment_thread_status 仅预览。改变共享状态前须确认目标与授权，再单独调用 continue_comment_status。若结果未核实，不要重试。不能发布评论。

## 交付

要交付 React 代码，在桌面会话中用 export_jsx 传 fileId 和 nodeId。按组件导出时用 export_jsx_component 传 fileId 和本地 componentId。先核对每个文字层正文和父子关系，再看 code、observedAt、missingAssets 和 unknownLayouts。交付前检查字体与图像。需要真实节点截图时，get_screenshot 使用当前选区已有的 PNG 或 JPG 预设，保留一份下载文件。优先复用已有 exportId 来缩放或裁切。

本地稿用 finish_working_on_nodes 返回 HTML，或用 export、export_combined_pdf 生成文件。不会自动更新 Paper。独立桌面会话在原生画布上按次编辑，先检查可见界面再发操作。修改后检查图层、属性和尺寸，确保重名层没有误改。对无法读回的字段明确说明限制。只有确认 Paper 中已经呈现的结果才能称为已写入画布。

桌面会话在 get_basic_info 的 workingNodes.rows 查看本地工作标记。完成后用 finish_working_on_nodes 传 fileId 和可选 nodeIds，清除自己的标记。标记只在同一桌面宿主内共享，不会改变 Paper 协作状态。
