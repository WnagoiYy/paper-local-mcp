# Windows 前台文字实验

适用于 x64 Windows 上安装在 `%ProgramFiles%\Paper\Paper.exe` 的 Paper Desktop。默认关闭。它只处理你已在前台整段选中的单行文字，不会打开文件、切换窗口或监听文档。不调用官方 MCP，不读写剪贴板。

**验证范围**　原生项目已编译。模拟画布和标准 MCP 客户端已验证选区、预览、拒绝条件和中文数据传递。没有用这个模块向真实 Paper 输入文字，也没有验证保存。实测辅助功能有时会把焦点报告为首页，遇到这种情况会拒绝操作。不要用重要原稿做首次测试。

## 启动独立的 stdio 服务

准备项目所需的 Node.js、.NET 8 Windows Desktop 运行时和兼容 SDK。在项目目录执行 `npm run build:windows-text`。MCP 客户端的启动命令为 `node`，参数为 `native/windows-text/server.mjs` 的绝对路径。从项目目录启动的等效命令如下。

```powershell
node native/windows-text/server.mjs
```

普通启动不加载该模块。检查 `connection_status.windowsText.enabled`，只有为真时才有此入口。服务不保持与 Paper 的长连接，`connected` 和 `liveTools` 不表示选区状态。

## 一次替换

1. 在测试副本中进入单个文字层的正文编辑状态，选中整段。保持 Paper 在前台，松开修饰键。只选中图层不够。
2. 调用 `get_selection({})`，核对返回的 `fileId`、`pageId` 和正文。`nodeId` 以 `wt1.` 开头，只在同一服务进程内有效。它不代表 Paper 的永久节点 ID。
3. `get_node_info({fileId,nodeIds:[nodeId]})` 和 `get_jsx({fileId,nodeId})` 会重新检查原选区。JSX 只表达文本，没有推断样式或父子关系。
4. 先预览。以下变量均取自上一步返回值。预览只读取缓存，不接触编辑器。

```js
const edit = { fileId, pageId, updates: [{ nodeId, html: '海上日出 🌅 &amp; 云海' }] }
await call('set_text_content', { ...edit, prepareOnly: true })
```

5. 确认前后内容和目标一致后，才用 `call('set_text_content', edit)` 提交一次。只接受单行、非空白、最多 512 个 UTF-16 代码单元的纯文本。可用 HTML 实体，不支持标签、富文本、换行、清空或多层批量更新。
6. `editorMatches: true` 只表示同一个编辑器回读一致。`persisted: false` 表示尚无保存证据。结束编辑后重新打开该层，核对正文与样式。如果输入中断或返回不确定，先检查画布，不要自动重试。

选区在 45 秒后失效。重新获取、提交或校验失败都会使旧引用失效。切换文件、窗口、页、编辑器或更改选区后须重新读取。检查和系统输入之间存在短暂竞态，操作时请保持窗口和选区不变。

## 实现与测试

### 桌面批量更新

允许使用 Windows 原生输入的独立宿主可以给 openDesktop 传入专用的 windowsText 实例。此选项与 stdio 启动参数相互独立，默认都关闭。Codex 电脑操作宿主限定使用 sky，保留默认设置。以下示例仅用于支持 Windows 原生输入的宿主集成。

~~~js
import { openDesktop } from './desktop.mjs'
import { windowsAdapter } from './src/windows/windows-text.mjs'

const session = await openDesktop(driver, paperWindow, { windowsText: windowsAdapter() })
~~~

宿主需提供桌面适配器使用的窗口和辅助功能操作，window.id 必须是对应的 Windows 窗口句柄。每个会话使用独立的 windowsAdapter()。窗口句柄和输入实现均由宿主提供，MCP 请求不能指定它们。

使用已有文字层的本地引用调用 set_text_content，传 fileId 和 updates。按 next 逐步核对并调用 continue_text_content。保留已有汉字、仅改数字的情况仍使用原来的按键路径。需要替换非 ASCII 字符时，input_unicode 会显示 before 和 expected。核对原文、目标文字和选区后再继续。一次只替换一个原始单行、单段文本，两端各限 512 个 UTF-16 代码单元。多行中文输入尚未接入。

执行前再次比对窗口、文件、页面、地址后缀和完整选区。原生模块回读后，桌面流程还会全选核对、退出编辑、重新打开所有目标并返回 updatedIdMap。退出前若失败，先检查实际内容，不重复发送。多层修改不会自动回滚。

普通客户端导入桌面快照后也可以用 prepareOnly=true 预览。plan 中 requiresWindowsText=true 表示提交依赖原桌面会话显式启用该模块。预览不会打开窗口或发送输入。

批量流程在模拟窗口中覆盖了两个同名文字层、中文、表情、HTML 实体、错误窗口、错误地址、正文漂移和输入后回读不符。尚未证实真实 Paper 的窗口句柄、焦点和选区能同时通过校验。

### 用 HTML 或 JSX 新建中文文字层

仅限上面明确启用 Windows 文字模块的独立宿主。新建单行正文的流程已在模拟窗口通过，未在真实 Paper 验证。默认宿主会在插入前拒绝需要此模块的内容。

~~~js
const source = '<div><span>海上日出 🌅</span><span>北岸</span></div>'
const plan = await session.call('plan_insert', {
  source, format: 'jsx', mode: 'insert-children'
})
~~~

1. 核对 requiresWindowsText 和 temporaryText。正文合计最多 256 个 UTF-16 代码单元。每个中文文字层须为单行，首尾无空白。要分行排版可在纵向 Flex 中分别使用多个 span。plan_component 和 write_jsx_component 创建无参静态组件时也可使用该路径，组件转换前会回读中文正文。仅通过模拟测试。
2. 用 write_jsx 传 fileId、targetNodeId、mode 和 jsx。使用 HTML 时改用 write_html 和 html。按 continue_insert 的 next 逐步查看。放置新文字层仍需检查画布和选点。
3. 若第一层需要中文输入，适配器先在已确认的新空层中输入临时字符 0，再全选。复制的同级文字层使用已选中的原文。检查 insert_unicode 的 args.before 和 args.text，核对无误后再继续。
4. 原生模块执行一次替换，桌面流程全选核对并重新进入编辑器读回。若失败，画布可能留下临时字符或部分内容。先检查当前图层，切勿重放整次插入。replace 仍需单独确认删除原层。

模拟测试覆盖了独立 JSX 新建与回读、向画框插入 HTML、同级中文图层、窗口内地址不一致时停止和正文不符时保留原层。

原生程序通过 Windows UI Automation 核对选区范围、编辑器、设计地址和前台进程。校验通过后用一组 [Unicode 键盘事件](https://learn.microsoft.com/en-us/windows/win32/api/winuser/ns-winuser-keybdinput) 发送正文。[SendInput](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-sendinput) 返回的事件数量不能证明 Paper 已保存。程序只重试回读，不会重复发送。

`npm run test:windows-text` 使用不含桌面输入实现的模拟画布，并从 Node 启动独立 .NET 测试进程，核对 UTF-8 正文、预览、回读和过期拒绝。`node --test tests/windows-text.test.mjs` 检查 MCP 调用、预览和隔离规则。两项测试都不会向桌面输入文字。

## 仍需真机验证

| 场景 | 判定标准 |
| --- | --- |
| 同一画布有两个相同的 01 | 只识别正在编辑且整段选中的那个。无法确认焦点时拒绝 |
| 前台是首页、搜索框或文件名输入框 | 不返回可提交的选区 |
| 预览后切换编辑器、文件或窗口 | 提交失败，原选区引用作废 |
| 替换为中文、表情和组合字符 | 另一层不变，正文回读逐字符一致，结束编辑并重新打开后仍一致 |
| 原生输入被中断 | 不重复发送，检查画布后再决定如何处理 |
