# Paper Local 网页文字试验

当前仅通过离线测试。真实 Paper 网页的可编辑区域、输入事件处理与保存行为仍需验证。扩展不会连接原生 Paper.exe 窗口。它仅向单个已选文字编辑区域发出输入操作，不读取私有文档对象。

## 连接

1. 使用者允许加载扩展后，在 Chromium 测试配置中加载 [browser 目录](browser/manifest.json) 的未打包扩展。扩展仅声明 activeTab 和 scripting，未要求常驻站点权限、调试权限或剪贴板权限。
2. 在已登录的 Paper 网页中打开目标文件和页面。通过 paper_local 调用 browser_connect，获取一次性配对码，在当前页的扩展弹窗中手动输入。配对有效期为 5 分钟。不要把配对码放进项目、截图或工单。
3. browser_status 检查连接。browser_get_basic_info 核对当前文件和页面。切换页面、关闭或重载标签页后需要重新配对。使用结束时调用 browser_disconnect 或点击断开连接。

## 读写

- 在画布中进入一个纯文字层，选中全部正文。不要选中评论、表单或其他输入框。browser_get_selection 会返回当前内容 text、选中文字 selected、临时 nodeId 和 revision。核对内容和位置，确认 plainEditor 为 true，selected 与 text 一致。
- browser_set_text_content 传入 fileId、revision、旧值 expected，并在 nodeId 加 text 或单条 updates 中选一种。text 可含换行。updates 形如 `[{nodeId, html:"山间晨光 🌤️<br>日出 06:42 &amp; 云海"}]`。仅接受纯文本、实体和换行，不能带格式。若确认是新建的空画布正文，要求 emptyEditor 为 true，传 expected 为空字符串、allowEmpty 为 true。
- 引用只适用于当前编辑元素，45 秒失效，一次写入后必须重新读取。跳过含链接、混合样式或嵌入内容的文字。浏览器可能把新行存为 div 或 br，最终以重新打开后的显示文字为准。
- editorMatches 仅展示浏览器输入事件和文本回读是否符合预期。退出编辑后重新打开同一图层，用 browser_get_node_info 核对，再在桌面端确认是否同步。输入结果不确定时不要自动重试。browser_get_computed_styles 返回的是网页编辑器的 CSS。

## 边界与复查

服务启动时不开端口。browser_connect 临时绑定 127.0.0.1 的随机端口，接受单个扩展会话。连接最长 15 分钟，保活消息不读取页面。网页切换和超时会阻止后续写入。请只在可信本机使用。

运行 `node --test browser.test.mjs` 验证 stdio、配对与离线编辑。测试拦截全部网页请求，在离线 Edge 中用合成 HTML 验证空元素和 br 占位、中文多行往返、emoji、纯文本转义、撤销、富文本拒绝和选区变化。测试检查复制、剪切和粘贴事件均未触发。通过模拟扩展端的 WebSocket 客户端调用编辑函数，不安装扩展，不接触实际 Paper 账户。浏览器的 insertText 实现可能因版本或富文本编辑器而异。
