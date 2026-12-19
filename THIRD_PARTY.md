# ToyCreator 许可与署名

Copyright © 2026 kyleliui1313-coder · [ToyCreator](https://github.com/kyleliui1313-coder/ToyCreator)

## 自有内容

- 程序代码、构建脚本和随程序分发的自有界面资源按 [GNU GPL 第 3 版](LICENSE)（GPL-3.0-only）提供，不附带任何担保。完整对应源码见 [v0.2.3](https://github.com/kyleliui1313-coder/ToyCreator/tree/v0.2.3)。
- TCX F1-R 的自有零件网格、预览图、装配设计，原创摩托车装配设计以及自研打印件（40490、41239 替代梁）采用 [CC BY-SA 4.0](LICENSE-MODELS.txt)。代码中的原创造型数据同样适用。示例署名为“ToyCreator 原创模型 © 2026 kyleliui1313-coder，[项目来源](https://github.com/kyleliui1313-coder/ToyCreator)，[CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)”。如有修改，请注明改动，分享改编作品时遵循相同或兼容许可。
- 以上许可不授予商标权，也不表示项目方为衍生产品背书。下列第三方内容保留各自的许可和署名。

## 模型与连接数据

- [LDraw 官方零件库](https://library.ldraw.org/)提供了 `public/models/parts/*.mpd` 里的零件和子件。项目将依赖打包到 MPD，并在预览时换算单位和配色。各文件保留作者与许可头，另见[来源记录](public/ldraw/attribution.json)、[说明](public/ldraw/CAreadme.txt)、[CC BY 2.0](public/ldraw/CAlicense.txt) 和 [CC BY 4.0](public/ldraw/CAlicense4.txt)。由这些几何转换、修补的打印件保留原始署名和适用许可。
- 套装 42036 的直梁、销和配色统计来自 Philippe Hurbain (Philo) 的 [LDraw OMR 参考模型](https://library.ldraw.org/omr/sets/47)，采用 [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/)。本项目不附带该整车模型。
- [LDCad Shadow Library](https://github.com/RolandMelkert/LDCadShadowLibrary) 提供部分接口定义。项目换算了坐标、单位和姿态。改编数据沿用 CC BY-SA 4.0，详见[摩托车接口](public/licenses/motorcycle-shadow/source.json)、[发动机接口](public/licenses/ldcad-shadow/source.json)及[许可全文](public/licenses/motorcycle-shadow/LICENSE.md)。

## 教程动画

- 环绕飞入参考 [Brickify](https://github.com/hamnaanaa/brickify/blob/1564bb3b2704c522e084fdb1b2a3ce9d3f11d300/pipeline/make_viewer.py) 的径向起点、缓动和环绕镜头。[MIT 许可](public/licenses/Brickify-MIT.txt)
- 弧线翻转参考 [TNTViewer](https://github.com/yomboprime/TNTViewer) 的曲线与旋转插值。[MIT 许可](public/licenses/TNTViewer-MIT.txt)

## 字体和依赖

- [HowlingEqHiSansLite](public/licenses/HowlingEqHiSansLite-OFL.txt) 和 [Inter](public/licenses/Inter-OFL.txt) 均使用 SIL Open Font License 1.1。
- React、React DOM、Scheduler、Lucide、Three.js、three-mesh-bvh、fflate、Manifold 和 Tauri API 的声明见 [public/licenses](public/licenses)。
- Windows x64 的 Rust 依赖、版本、上游源码和许可见 [Rust-dependencies.txt](public/licenses/Rust-dependencies.txt)。锁定版本见 [Cargo.lock](src-tauri/Cargo.lock) 和 [package-lock.json](package-lock.json)。
