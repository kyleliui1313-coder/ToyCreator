# ToyCreator

ToyCreator 是一款 Windows 积木创作工具。给赛车换色，点击一个零件单独修改，再把作品做成拼装教学视频。

**[下载最新版 Windows x64](https://github.com/kyleliui1313-coder/ToyCreator/releases/latest)** · [反馈问题](https://github.com/kyleliui1313-coder/ToyCreator/issues) · [许可与署名](THIRD_PARTY.md)

![ToyCreator 中的 TCX F1-R 和车身配色工具](docs/creator.png)

## 第一次使用

1. 从 Releases 下载以 `-setup.exe` 结尾的安装程序。免安装版请下载 `-windows-x64.zip`，完整解压后运行 `ToyCreator.exe`。两种方式均需要 Microsoft Edge WebView2 运行时。
2. 默认赛车 TCX F1-R 含 180 个零件。拖动画面旋转，滚轮缩放，点击色板更换主色。点击零件后只修改该零件，按 Esc 退出局部修改。
3. 也可以输入“搭一辆蓝色摩托车”或“搭一架飞机”。本地模式支持赛车、摩托车、飞机、机器人和小狗，可用参考图取色。
4. 按 Ctrl+S 保存，在“我的作品”里重新打开。Ctrl+Z 撤销，Ctrl+Y 重做。关闭窗口前请保存改动。

## 拼装与导出

- **零件清单** 按型号和颜色统计用量，显示估算尺寸。套装 42036 模式仅按参考模型统计部分梁和销，保留原色。
- **流道板** 将支持的零件排板并导出 STL。9 孔和 13 孔梁使用 TCX 规格的替代件。打印前请核对尺寸与实际配合。
- **视频教程** 支持逐步教学、环绕飞入和弧线翻转。编码格式取决于 WebView2 的支持情况。展示动画可能出现零件穿插。
- **插件** 可从 GitHub 或本地 JSON、ZIP 导入提示词和工具快捷方式。参考[插件示例](examples/toycreator-plugin.json)。

连接与碰撞检查针对数字模型。实物强度、装配顺序和可搭建性仍需验证。

## 数据与可选 AI

作品保存在本机。默认模式无需配置云端账号，图片只在本地提取配色。需要模型辅助设计时，在启动应用前为进程设置以下环境变量。

| 变量 | 用途 |
| --- | --- |
| `CREATOR_ENDPOINT` | 兼容 Chat Completions 的完整接口地址 |
| `CREATOR_MODEL` | 支持 JSON 输出的模型名，使用图片时还需支持视觉输入 |
| `CREATOR_KEY` | 服务要求的访问密钥，可选 |

配置后，发送设计指令可能将描述、当前设计、库存或选中零件信息和所选参考图发给该服务。请勿把密钥写入仓库。模型调用可能产生费用。

## 从源码构建

在 Windows x64 上安装 Node.js 22.12 或更高版本、Rust stable MSVC 工具链、Visual Studio C++ 构建工具、Windows SDK 和 WebView2。首次打包需要联网获取依赖和 NSIS 工具。

```powershell
git clone https://github.com/kyleliui1313-coder/ToyCreator.git
Set-Location ToyCreator
npm.cmd ci
.\package.ps1
```

脚本执行装配、对称性和动画测试，构建桌面应用，并在 `release/` 下生成安装程序、免安装 ZIP 和 SHA-256 校验文件。

只验证前端可运行 `npm.cmd test` 和 `npm.cmd run build`。运行 `node startup-ui.mjs` 可检查开场、换色和作品存取。浏览器测试需要提供 `playwright-core` 或设置 `PLAYWRIGHT_MODULE` 为该模块的文件 URL，并将 `CHROME_PATH` 指向支持 H.264 的浏览器。

## 许可

自有代码采用 [GPL-3.0-only](LICENSE)，原创模型采用 [CC BY-SA 4.0](LICENSE-MODELS.txt)。第三方零件、字体、算法和连接数据沿用各自许可。适用范围和署名见[资源及第三方声明](THIRD_PARTY.md)。
