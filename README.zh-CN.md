# Vault 规划器（非官方）

**▶ [直接在浏览器里打开](https://jerryght04.github.io/vault-planner/)**：不用安装，文件只留在你自己的电脑上。

在浏览器里搭 USSA **Vault** 模块化收纳柜，自动出零件清单、耗材配色、分好盘的 3MF 和装配说明。

> 与 USSA 无关，也未获其认可。**本仓库不含任何 Vault 的模型、图纸或文档。**
> 请向原作者购买文件，并遵守其授权条款。

<p><img src="docs/images/1-cabinet.jpg" alt="3D 拼装、配色和零件清单" width="100%"></p>
<p><img src="docs/images/5-manual.jpg" alt="生成的装配说明书" width="49%"> <img src="docs/images/2-dividers.jpg" alt="抽屉分隔板" width="49%"></p>
<p><img src="docs/images/3-print-plate.jpg" alt="打印盘预览" width="49%"> <img src="docs/images/4-exploded.jpg" alt="爆炸图" width="49%"></p>

## 打印机

内置拓竹、Prusa、创想三维、Elegoo、Anycubic、Qidi、Sovol、Voron 的打印尺寸，也可以自定义。
打印预设和防失败设置只写给拓竹机型；PrusaSlicer 和 Cura 读不出分盘布局。

## 纯浏览器版（什么都不用装）

静态页面，所有处理都在网页里完成：选择你的 Vault 文件夹，文件只在本机读取，不会上传。
方案和耗材保存在这个浏览器里（换设备用“导出方案”）。

```bash
python3 scripts/build_web.py          # 生成 dist/
python3 -m http.server -d dist 8000   # 打开 http://localhost:8000/
```

`dist/` 可以放到任何静态网站托管。GitHub Pages 用手动触发的 “web app” 工作流。

- Chrome、Edge 会记住文件夹；Firefox、Safari 每次打开都要重新选。
- 需要较新的桌面浏览器。最大的 XL 模块（单个约 350 MB）大约需要 1.5 GB 空闲内存。

## 本机运行

文件只留在你自己的电脑上。需要 Python 3.9+。

用 [uv](https://docs.astral.sh/uv/)（Windows、macOS、Linux 通用）：

```bash
git clone https://github.com/JerryGHT04/vault-planner.git
cd vault-planner
uvx --from . vault-planner
```

或者用 pip：

```bash
pip install .
vault-planner
```

浏览器打开 http://127.0.0.1:8765/ 。首次使用时选择你解压 Vault 文件的文件夹（里面有 `DRAWERS`、`SUSTAINERS`）。
也可以直接指定：`vault-planner --vault ~/Downloads/Vault`。

### NAS / 常开服务器（Docker）

```bash
VAULT_DIR=/你的/Vault/路径 docker compose up -d --build
```

然后在局域网任意设备打开 `http://<服务器>:8765/`。

国内网络可换镜像：`docker compose build --build-arg BASE=<镜像>/library/python:3.12-slim --build-arg PIP_INDEX=https://pypi.tuna.tsinghua.edu.cn/simple`

## 注意

- 没有登录功能，只在本机或家里局域网用，不要暴露到公网。
- 零件清单规则是按文件命名和说明书推断的，打印前请核对。
- 打印参数只是起点，长时间打印前看一眼切片预览。

其他选项见 [English README](README.md#options)。代码采用 MIT 许可，不涵盖任何 Vault 文件。
