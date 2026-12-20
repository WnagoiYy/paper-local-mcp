import { readFileSync } from 'node:fs'
import { z } from 'zod'

const load = (path) => readFileSync(new URL(path, import.meta.url), 'utf8').trim()
const code = (path) => '~~~jsx\n' + load(path) + '\n~~~'
const topics = new Map([
  ['paper-mcp-instructions', () => load('../../docs/GUIDE.md')],
  [
    'mobile-status-bar',
    () => `# 移动端状态栏

这是 390 × 44 的可编辑示例，时间、网络和电量使用三层文字。画板已含系统状态栏时不要重复插入。背景沿用画板，深色背景请将三处文字改为浅色。

${code('../../examples/MobileStatusBar.jsx')}

左右各留 20px，中间间距为画板宽度减 164px。调整宽度时同步修改 width 和外层 gap。以目标设备的安全区为准，留出顶部传感器区域。检查 9:41 和 85% 是否完整显示。

桌面会话先用 plan_insert 传 format 为 jsx、source 为上面的标记。核对目标后用 write_jsx 插入。普通草稿可将标记插入本地画板，再用 get_screenshot 检查。该示例只展示静态数据。`,
  ],
  [
    'figma-import',
    () => `# 从设计源重建可编辑图层

1. 取得用户有权使用的设计数据。优先读取画板尺寸、布局、字体、变量、文字和 SVG 等原始资源。只有截图时标出估算值。
2. 按画板和重复组件列出对应关系。Figma 的水平和垂直自动布局可分别表达为 flex 的 row 和 column。将间距映射到 gap，内边距写成两值 padding。对约束、遮罩、布尔形状和混合效果单独记录差异。
3. 在桌面会话用 get_basic_info 核对目标，再用 create_artboard 创建独立画板。将设计拆成可编辑的 Flex 与文字层，先用 plan_insert 预检，再按视觉组执行 write_jsx。图片与复杂矢量不要当成已恢复的原生图层。
4. 用 get_children、get_computed_styles 和 get_screenshot 对照层级、尺寸、字形、裁切与位置。明确列出无法还原的部分。

独立服务不解析 .fig 二进制文件，也不自动登录 Figma。不要把整个页面截图当作可编辑结果。`,
  ],
  [
    'image-generation',
    () => `# 设计中的图片

独立模式不执行 paper-gen:// 生成请求。需要新素材时先使用用户指定的图像工具，按目标容器比例生成独立素材。记录原图、裁切方式、焦点和文字留白。没有已授权的生成工具时保留目标尺寸，明确说明缺失的素材。

已有画布图片可在桌面会话通过 get_fill_image 读取。先选择非图片层，再选择目标行，核对 Fill 和尺寸。用 begin_rename 和 cancel_field 确认节点，随后传 fileId 和 nodeId。该工具仅请求属性面板中可见的单个公开 Paper 图片链接。需要 JPEG 预览时，向普通服务传原图网址、宽高和 maxEdge。检测到多填充、登录要求或选区变化时停止。

普通草稿和桌面文档各自独立。输出图片文件不能证明已写入原生画布。`,
  ],
  [
    'components/using',
    () => `# 使用现有组件

先用 select_panel 切到 Components，再调用 list_components。关闭搜索，核对 count、visible、名称唯一性和文件。读取行上的 jsx，不要为查看详情直接点击组件行，点击可能新增实例。

已有无覆盖实例可以通过 get_jsx 的 asInstance 选项取回默认导入。导入只在对应文件中有效。用 plan_insert 预检后回到 Design，再用 write_jsx 的 insert 模式放置。逐步核对 continue_insert、place_instance、实例名和新增图层。按实际位置检查是否重叠。

用 find_nodes 的 componentId 条件查找已观察的实例。reset_overrides 会清除已有覆盖和子层改动。先核对具体实例和影响，确认后才提交。更名后重新读取组件引用。`,
  ],
  [
    'components/creating',
    () => `# 创建静态组件

桌面入口接受一个导出的无参 PascalCase 函数，也支持 const 箭头函数和同名的单独默认导出。根层用 Flex，子层用静态 div 和 span。不要嵌入事件、外部脚本、运行时表达式或未经验证的导入。

${code('../../examples/PageCount.input.jsx')}

先调用 plan_component，module 传完整函数。核对 count 和 name，再调用 write_jsx_component，传 fileId 和相同的 jsx。第一次只生成计划。检查 requiresWindowsText 和 temporaryText，单行中文依赖已启用原生文字模块的独立宿主。逐步核对 continue_insert。需要保留新实例时传 keepInstance=true。若计划返回 requiresRemovalConfirmation=true，等到 remove_created_instance 再单独征求用户确认。该步骤会删除新实例及全部子层，取消则保留实例。删除后还要复查组件库。

如果 Design 和 Components 标签可用，流程先核对库内重名，转换后再检查新增条目并切回 Design。libraryVerified 为 true 时，componentId 是本地引用。仅在还需要额外实例时将 instanceJsx 交给 write_jsx。若未验证，先用 list_components 检查组件库。conversionInputSent 表示已经发出转换操作，中止不会撤销，切勿重复创建。

这个入口不能更新已有定义。get_jsx_component 从无覆盖实例重建部分代码，不能恢复原始参数、逻辑或 Paper 原生代码关联。

桌面宿主配置 componentProject 后，set_component_link 可在本地关联已核对的无参静态组件和调用示例。用 get_jsx_component 查看 link，用 export_jsx 核对 sourceLinks。显式指定 reuseLinkedComponents 和 outputFilePath 才会按输出位置生成引用。link 传 null 仅清除本地记录。`,
  ],
  [
    'components/extracting',
    () => `# 从现有图层提取组件

1. 用 find_nodes 找到重复区域，再用 inspect_subtree 核对父子关系、可见文字和尺寸。先排除已有实例、不同状态和仅外观相似的图层。
2. 为代表性的完整父层保留导出记录。检查它是否包含不应共享的内容。选中目标后，用 open_layer_menu 传最新行号和名称。
3. 对照 menuTarget 和 createComponent 命令，再用 create_component_from_layer 转为组件。回读实例名、图层顺序和组件库条目。
4. 新增一个实例后先验收外观和尺寸。替换其他副本会影响已有内容，先明确范围。不要自动删除原图层。`,
  ],
  [
    'components/breaking-changes',
    () => `# 评估组件变更

先列出组件来源、调用位置、必要参数、默认值、插槽、实例覆盖和导出形式。用 list_components 和 find_nodes 查询当前文件中的可见实例。折叠、其他页面和其他文件需要单独核对，空列表不能证明没有依赖。

改名、移除参数、调整类型或拆分组件前，先保存代表性状态的 JSX 和截图。对照最长文字、空值、禁用态和深浅背景。保留旧版，先在独立位置验证替代版本，再逐项迁移并检查原有覆盖。

桌面入口暂不能直接改写主组件源码或同步仓库引用。不要用 reset_overrides 代替迁移，重置会丢失实例定制。`,
  ],
  [
    'components/shaders',
    () => `# 着色器

独立桌面路径支持 StaticMeshGradient。用 get_node_info 检查 node.shader.props，get_jsx 导出静态导入及标签。需要输入示例和参数单位时，读取 components/shaders/StaticMeshGradient。

新建前在 Design 确认画布中心有空位，使用 plan_insert 预检。修改已有节点时传 fileId 和 updates 给 update_props，再按 continue_shader_batch 逐步回读。普通客户端导入检查记录后可用 prepareOnly 生成计划。未知参数不应静默丢弃，未核对的着色器不应自动替换。`,
  ],
  [
    'components/shaders/StaticMeshGradient',
    () => `# StaticMeshGradient

${code('../../examples/StaticMeshGradient.input.jsx')}

用 plan_insert 预检整个示例。新建使用原生 800 × 600 初始大小。可提供四个不透明六位十六进制颜色，省略 colors 则沿用默认色。

- scale 是倍率，取值 0.01 到 10。positions 取值 0 到 100。
- waveX、waveXShift、waveY、waveYShift 和 mixing 取值 0 到 1。面板中的 55% 对应 0.55。
- rotation 使用度数，取值 −360 到 360。offsetX、offsetY 取值 −1 到 1。
- 写入时还要满足面板精度和当前工具校验。修改后同时核对数值框与滑杆，检查画布和导出的 JSX。`,
  ],
])
export const guideTopics = [...topics.keys()]
export const guideShape = { topic: z.enum(guideTopics) }
export const guideDescription =
  'Read an independent Paper Local workflow. Topics: ' +
  guideTopics.join(', ') +
  '. Includes static JSX examples. No external request.'
export function guide(topic, desktop = false) {
  const render = topics.get(topic)
  if (!render) throw Error('Unsupported independent guide topic')
  const body = render()
  if (topic !== 'paper-mcp-instructions') return body
  const nav = '\n\n## 可按主题读取\n\n' + guideTopics.slice(1).join('、')
  if (!desktop) return body + nav
  return (
    '# Paper 独立桌面会话\n\n当前工具直接操作已打开的 Paper 桌面窗口。用 get_basic_info 查看文件和页面，再用 get_selection 检查选区。先核对当前界面，每次只执行一个步骤。普通客户端的连接检查、草稿交付和离线预览需要在独立 stdio 服务中调用。\n\n' +
    body.slice(body.indexOf('## 设计决策')) +
    nav
  )
}
