# SCI95 Web Runner

面向基于 SCI95 字节码虚拟机的 Windows 95 混合模式 CD-ROM 遗留软件的净室（Clean-Room）数字保存工具链与零依赖 Web 运行器。

## 保存动机

Windows 95 时期的混合模式 CD-ROM 软件通常高度依赖物理光盘介质（同时包含数据轨与 CD-DA 音轨）、专有资产压缩格式以及旧版 Win32/MCI API。随着物理光盘逐渐氧化损坏、现代操作系统不再提供原生兼容，这类软件的可执行逻辑与音画资产正面临永久消失的风险。

本项目将**离线二进制提取**与**开放 Web 标准运行器**（原生 HTML、CSS、ES Modules、Canvas 2D 与 HTML5 媒体元素）解耦，使遗留软件无需依赖第三方库或原生操作系统模拟器，即可在现代跨平台浏览器环境中进行检视与运行。

## 核心能力

* **离线资产解压与字节码提取（`extractor/`）**
  * 零依赖 Python（2.7 / 3.x）工具集，支持自动识别 `XOR 0xFF` 混淆、未压缩 Mode 0 载荷，以及 Mode 1/2 基于行步长的 LZ/RLE 解压，可将专有资源还原为标准 `.bmp` 图像与原始脚本二进制文件。
  * 覆盖 156 条指令（`0x0000`–`0x0880`）的控制流图（CFG）反汇编器，支持 `CALL_TABLE`（`0x0022`）指针表发现、外部入口点空洞探测、JSON IR 生成、可读汇编导出，以及逐脚本的字节覆盖率与未覆盖空洞报告。
* **32 任务协作式虚拟机（`js/vm.js`）**
  * 采用结构化 JSON IR 与原始解压二进制内存相结合的双视图执行模型（支持 `CALL_TABLE`、`ARR_GET`/`ARR_SET`、`MEM_READ`/`MEM_WRITE`）。
  * 支持 32 个协作式任务、64 个全局数值寄存器（`G`）、128 个全局字符串寄存器（`S`）、每任务 32 个局部寄存器（`L`）、交互式精灵按钮、文本菜单以及 Win95 风格的模态/输入对话框。
* **8-bit 调色板与 24-bit 多窗口图形合成（`js/bmp.js`、`js/graphics.js`）**
  * 纯 JavaScript 实现的 Windows BMP 解码器（支持未压缩 8-bit 索引色与 24/32-bit RGB），保留 8-bit 调色板索引以确保透明色键（color-key）精确还原。
  * 支持 32 个离屏 8-bit 索引缓冲区、16 个可拖拽 24-bit 窗口、32 个矩形区域快照、平铺绘制，以及多种转场效果（抖动、扫描线、淡入淡出与位平面）。
* **音频、CD-DA 与旧版视频处理（`js/audio.js`）**
  * 支持单次与循环 WAV 音效播放，并通过 `BGM/` 目录下的本地翻录音轨模拟 CD-DA 背景音乐（自动适配混合模式光盘的音轨号偏移）。
  * 视频覆盖层支持 `.mp4`/`.webm`/`.avi`；当浏览器无法原生解码旧版 Win95 AVI 编码时，自动触发 1.2 秒后跳过降级机制以避免卡死。
* **内置浏览器调试器（`index.html`、`js/main.js`）**
  * 提供实时素材目录检测、活动 32 任务调度表、非零 `G`/`S` 全局变量实时检视、最近指令执行轨迹、暂停/单步执行，以及虚拟桌面分辨率与缩放控制（`640×480` / `800×600`）。

## 仓库结构

```text
sci95-web-runner/
├── extractor/
│   ├── unpack_ibm.py             # 将专有图像/二进制资产解压为 .bmp/.bin
│   ├── parse_isd.py              # 将 .ISD 脚本解包为原始字节码与 Shift-JIS 文本预览
│   └── decompile_sci_to_json.py  # 156 指令 CFG 反编译器 -> JSON IR 与可读汇编
├── css/
│   └── style.css                 # 运行器界面与 Win95 窗口/对话框样式
├── js/
│   ├── audio.js                  # WAV、CD-DA 音轨模拟与视频覆盖层管理
│   ├── bmp.js                    # 纯 JS 8-bit 索引色与 24/32-bit BMP 解码器
│   ├── config.js                 # BYOA 清单与资产 URL 解析器
│   ├── graphics.js               # 双缓冲与多窗口 Canvas 2D 合成器
│   ├── main.js                   # 帧循环、输入绑定与实时调试器界面
│   └── vm.js                     # 32 任务协作式字节码虚拟机
├── index.html                    # Web 运行器入口页面
├── serve.py                      # 零依赖本地 HTTP 服务（支持 Range 与 NFD/NFC 编码）
├── manifest.example.json         # 资源清单结构示例
├── .gitignore
├── LICENSE
├── README.md
└── README_CN.md
```

## 快速开始（BYOA —— 用户自带原版资产）

本仓库**不包含任何受版权保护的游戏资产、可执行二进制、脚本或音频文件**。用户需从个人合法持有的兼容介质中在本地自行提取资产。

### 1. 离线提取资产

```bash
# 1) 将压缩位图资产解包为标准 .bmp 文件
python extractor/unpack_ibm.py <IBM目录路径> IBM_unpacked

# 2) 将 .ISD 脚本解包为原始二进制字节码 (*_unpacked.bin)
python extractor/parse_isd.py <ISD目录路径> ISD_unpacked

# 3) 将解包后的脚本二进制反编译为 JSON IR (*_ir.json)
python extractor/decompile_sci_to_json.py ISD_unpacked ISD_decompiled
```

### 2. 准备本地资产目录与清单

将提取出的文件夹和本地 `manifest.json`（字段格式参考 `manifest.example.json`）放置在 `sci95-web-runner/` 内部或其**上一级目录**（推荐放在上一级以保持仓库目录整洁）：

```text
workspace/
├── manifest.json         # 根据原版资源索引在本地生成的清单文件
├── ISD_decompiled/       # *_ir.json 文件（同时兼容 ISD_decomplied/ 拼写）
├── ISD_unpacked/         # 供原始内存与查表指令读取的 *_unpacked.bin 文件
├── IBM_unpacked/         # 标准 .bmp（或 .png）图像文件
├── WAV/                  # 未压缩 .wav 音效与循环音频
├── BGM/                  # 翻录的 CD-DA 音轨（.m4a/.aac/.mp3/.ogg/.wav/.flac）
├── AVI/                  # 可选视频文件（优先加载转码后的 .mp4/.webm）
└── sci95-web-runner/
```

> **旧版 AVI 转码（可选）：** 现代浏览器无法原生解码 1990 年代的 Indeo/Cinepak AVI 视频流。运行器会在检测到解码失败时于 1.2 秒后自动跳过；如需原生播放，可在本地转码为同名现代容器格式（运行器会优先加载）：
> ```bash
> ffmpeg -i AVI/INTRO.AVI -c:v libx264 -pix_fmt yuv420p -c:a aac AVI/INTRO.mp4
> ```

### 3. 启动本地服务

```bash
cd sci95-web-runner
python serve.py          # 默认地址：http://127.0.0.1:8080/（可传入端口号覆盖）
```

`serve.py` 兼容 Python 2.7 与 3.x，零外部依赖。它会自动扫描当前目录及上一级目录中的素材文件夹与 `manifest.json`，统一处理 macOS 下的日文文件名 NFD/NFC 编码，并支持音视频播放所需的 HTTP `Range` 请求。

在浏览器中打开 `http://127.0.0.1:8080/`，点击 **启动 TASK0** 按钮以解锁浏览器音频并启动虚拟机。

## 操作与调试器

* **左键点击 / `Enter` / `Space`**：确认选项、推进文本、关闭等待标记或跳过当前视频。
* **右键点击 / `Esc`**：取消（对应 `BTN_WAIT` / `MENU_WAIT` 返回 `0xFF`）或跳过当前视频。
* **按住 `Ctrl`**：快进文字输出。
* **顶部工具栏**：支持重启 `TASK0`、暂停/继续、单步执行字节码、跳过文字、自动跳过 AVI、独立静音 BGM/WAV、切换虚拟桌面分辨率（`640×480` / `800×600`）、调整显示缩放以及展开/折叠调试面板。

## 当前范围与路线图

**当前 MVP（`v0.1`）：**
* 存档/读档指令（`0x0701`、`0x0710`、`0x0711`）目前将 `G`/`S` 变量快照持久化至浏览器 `localStorage`（`sci95_save_*`）。
* 部分边缘 Win32/MCI 指令（如 MIDI 播放 `0x0800`–`0x0801`、系统原生文件对话框 `0x0610`、光标/系统菜单钩子以及视口裁剪）目前为最小桩实现或空操作。

**后续计划：**
* 提供自动化 `.lst` 资源索引解析器，直接生成 `manifest.json`。
* 支持原版 `.SAV` 二进制存档文件的字节级导入/导出兼容。
* 构建无版权合成测试卡带及自动化单元测试/往返校验套件。
* 沉淀独立的二进制格式与字节码规范文档（`docs/FORMAT_SPEC.md`）。

## 法律与数字保存声明

本项目是一项独立的净室（Clean-Room）软件保存工程，仅用于研究、互操作性与数字归档目的。本仓库不包含也不分发任何原版可执行代码、脚本、对白、图像或音频内容。原版商标与版权均归其各自权利人持有。

## 开源协议

本项目基于 [MIT License](LICENSE) 协议开源。