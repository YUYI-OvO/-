# PureRef 复刻版 — 独立桌面参考图板

> **本地跑：** `npm install` → `npm run dev`（或先 `npm run build` 再 `npm start`）
> **在 Windows 上打出 exe：** `npm run build:win`（得到免安装文件夹，里面有 exe，直接拷到 Windows 上双击就能跑）；要安装包用 `npm run build:win-installer`
> **交给另一个智能体去装：** 把整个文件夹发给它，说“按 README 装，先跑通 `npm run build`，再跑 `npm run build:win`”

## 声明（请先读）

PureRef 是闭源商业软件（pureref.com），**读不到它的源码**。本实现是按 PureRef
官方功能规格**从头写的等价重写，不是原程序复制**，代码、结构、界面均为本次新写。
名字里写“复刻版”是为了说明来源；发布、商用前请自行确认商标与授权问题。

## 这是什么

画画、做 mood board 时的参考图板：把图片拖进一张无限大的画布，随便摆、缩放、旋转、
裁剪，窗口可以一直置顶悬在绘图软件上面对照着画。界面极简，就干这一件事。
对标 PureRef 官方功能页（2026-12-06 核对）：拖放图片、始终置顶、极简界面、
写备注、灰度开关、排列对齐、跨平台（Windows / Mac / Linux）。

## 功能清单

- **无限画布**：空白处拖动平移（或空格+拖动/中键拖动）、滚轮以光标为中心缩放（0.05×–20×）、
  一键适应窗口（F）、实际大小 100%（Ctrl+1）、右下角小地图（点击跳转、拖动平移）。
- **图片**：从文件管理器拖放、Ctrl+V 粘贴剪贴板图片（截图、浏览器复制的图都行）、
  从浏览器直接拖图片 URL 进来；支持 PNG / JPG / WebP / GIF（静态帧）。
  选中后可移动、拖角等比缩放、拖边自由拉伸、拖动旋转手柄旋转（按住 Shift 按 15° 吸附）、
  裁剪（双击图片或按 C，Enter 确认，Esc 取消）、水平/垂直翻转、单张灰度开关、
  复制（Ctrl+D）、删除、锁定、层级调整（置顶/置底/上移/下移）。
- **多选与排列**：Shift+点选、框选；多选时可左/右/居中/顶/底对齐、横向/纵向均分。
- **文字备注**：双击空白处新建，输入文字，Enter 完成，Shift+Enter 换行，可拖动。
- **窗口**：始终置顶开关（Ctrl+T，招牌功能）、窗口透明度调节（30%–100%）、
  无边框极简界面、极简模式（Ctrl+M，隐藏工具栏/状态栏/小地图，只留画布）。
- **保存/打开**：看板文件 `.YUYI`（兼容 `.yuyi` 和旧版 `.pureref.json`），Ctrl+S 保存、Ctrl+Shift+S 另存为、
  支持打开旧看板、导出整块看板拼合 PNG（2 倍清晰度）。
- **撤销重做**：Ctrl+Z / Ctrl+Y（最多 100 步）。
- **性能**：拖动、平移、缩放时只改 DOM transform，不重渲染整棵 React 树；
  图片多也不会一顿一顿（之前无限画布项目吃过的教训）。

## 快捷键

| 按键 | 作用 |
| --- | --- |
| Ctrl+V | 粘贴剪贴板图片 |
| Ctrl+S / Ctrl+Shift+S | 保存 / 另存为 |
| Ctrl+O / Ctrl+N | 打开看板 / 新建空白看板 |
| Ctrl+Z / Ctrl+Y | 撤销 / 重做 |
| Ctrl+D | 复制选中 |
| Delete | 删除选中 |
| Ctrl+A | 全选 |
| 空格+拖动 / 中键拖动 | 平移画布 |
| 滚轮 | 以光标为中心缩放 |
| F | 适应窗口 |
| Ctrl+1 | 实际大小 100% |
| Ctrl+= / Ctrl+- | 放大 / 缩小 |
| Ctrl+T | 始终置顶开关 |
| Ctrl+M | 极简模式开关 |
| C | 裁剪选中的图片（Enter 确认，Esc 取消） |
| R | 选中图片顺时针转 90° |
| 双击空白处 | 新建文字备注 |
| 双击图片 | 进入裁剪模式 |
| 右键 | 更多操作 |

## 看板文件格式 `.YUYI`

图片以 **base64 data URL 内嵌**进 JSON，一个文件就是一整块看板。

- 优点：换电脑、发给别人、备份都直接拷走一个文件，不会丢图；行为和 PureRef 官方 .pur 一致。
- 缺点：图片一多文件就大（20 张 2MB 的图 ≈ 55MB 的 json），保存/打开会慢一点。
- 备选方案：如果想省空间，可以改存“相对路径引用”模式——把 `src` 换成相对路径字符串，
  打开时再按路径读图；代价是移动文件就丢图。切换点只在 `src/lib/fileformat.ts` 的
  `serializeBoard` / `parseBoard` 两个函数里，渲染层不用改。

## 本地运行

环境要求：**Node.js 20+**（实测 Node v24.22.1）、npm 10+。Windows 10/11、macOS、Linux 都能跑。

```bash
npm install
npm run dev        # 开发模式：Vite 热更新 + Electron 窗口
# 或
npm run build      # 类型检查 + 编译主进程 + 构建渲染进程
npm start          # 运行打包好的版本
```

## 打包（Windows exe）

```bash
npm run build:win            # 免安装版：release/win-unpacked/ 里有 PureRef复刻版.exe，拷到 Windows 上双击即用
npm run build:win-installer   # 安装包（NSIS）：在 Windows 上跑；Linux 上跑需要 wine
npm run build:linux          # Linux 免安装版
```

注意：打包只产出程序文件，**不含你的看板数据**，看板存在你保存的 `.YUYI` 文件里。

## 目录结构

```
electron/
  main.ts        主进程：窗口、菜单、文件对话框、剪贴板、置顶/透明度、网络图片下载
  preload.ts     contextBridge：渲染进程唯一能调用的主进程接口
src/
  App.tsx        主界面：快捷键、菜单动作、布局、关闭前未保存提醒
  main.tsx       入口
  types.ts       数据模型（图片/文字节点、视口、看板文件）
  store.tsx      状态管理：节点增删改、撤销重做、保存/打开/导出
  lib/
    geometry.ts  坐标换算、缩放锚点、适应窗口、外接框
    fileformat.ts 看板文件读写、导出 PNG 拼合渲染
    drag.ts      指针手势跟踪（window 级监听）
  components/
    CanvasView.tsx    画布：平移/缩放/框选/拖放/右键菜单挂载
    ImageNodeView.tsx 图片节点：拖动、缩放手柄、旋转、裁剪
    TextNoteView.tsx  文字备注节点
    ContextMenu.tsx   右键菜单
    Minimap.tsx       小地图
    Toolbar.tsx       标题栏（无边框窗口控制）/ 工具栏 / 状态栏
    HelpDialog.tsx    快捷键一览 / 关于
scripts/dev.mjs  开发模式启动脚本
electron-builder.yml  打包配置
```

## 验证（2026-12-06，本机实测）

- `npm install` 通过（390 个包，Node v24.22.1）。
- `npm run build` 通过：渲染进程 + 主进程类型检查零错误，Vite 构建通过
 （前端 JS 269KB / gzip 85KB）。
- 程序实跑（Linux + Xvfb，Electron --no-sandbox）：窗口正常创建，界面完整渲染
  （标题栏、工具栏、点阵画布、空画布提示、状态栏），CDP 检查 6 项全过，
  运行期控制台错误 0 条。
- 纯逻辑单元测试通过：看板文件序列化往返（图片/裁剪/翻转/灰度/备注全保留）、
  非法文件抛错、外接框、适应窗口、缩放锚点固定、缩放上下限 0.05–20。
- Windows 打包：见下方。

### Windows 打包验证

- 2026-12-06 本机（Linux）实测 `npm run build:win` 全程通过：
  electron-builder 26.18.0 下载 Windows 版 Electron 35.7.5 并打包成功，
  产出 `release/win-unpacked/PureRef复刻版.exe`（201MB，PE32+ x64 GUI 程序，
  未签名——首次打开 Windows 可能会弹 SmartScreen，点“更多信息 → 仍要运行”即可）。
  整个 win-unpacked 文件夹 293MB，拷到 Windows 上双击 exe 就能跑，不用安装。
- `npm run build:win-installer`（NSIS 安装包）在 Linux 上需要 wine，未在本机验证；
  在 Windows 上跑可以直接出安装包。
- 包里**没有**放打包好的 exe（二进制太大，手机下不动），只有源码；按上面命令自己打。
