# 穿搭打分 · 微信小程序

拍照或从相册选图，裁剪后拖动分界线，识别上衣和裤子的颜色。小程序给出配色分析，用户自己打分并选择关联单品。保存后可以在历史页按日期、单品、颜色筛选和编辑。

## 目录和数据流

| 目录 | 职责 |
| --- | --- |
| `miniprogram/pages/` | 打分、仓库、灵感、历史、试衣五个原生微信标签页。打分页的裁剪和手势在 `index/crop.js` |
| `miniprogram/utils/` | `actions.js` 管理跨页参数和过期请求，`api.js` 处理请求和分页，`garments.js` 统一单品槽与选择器，`dates.js` 处理北京时间 |
| `outfit-worker/src/` | `worker.js` 分发路由，`database.js` 管理 Neon 和旧表迁移，`photos.js` 处理腾讯 COS。穿搭、单品、灵感、试穿、统计分别维护 |
| `index.html` | 可独立打开的网页版，保留打分与历史功能 |
| `ci/` | 微信开发版上传脚本和可选的本地 Git 钩子 |

颜色识别在端上完成。`analyzer.js` 从图片边缘估计背景色，排除肤色后按 HSV 分簇，每簇累计像素数量和 RGB 总和。保存穿搭、单品、收藏或身材照时会上传压缩图片。确认 AI 试穿后，Worker 将身材照和衣物照的签名地址发给阿里云 Aidge，结果图转存 COS。

**访问范围** 当前没有应用层登录校验。穿搭、衣橱、收藏、试穿记录及默认身材照由同一数据库的访问者共享。公开使用前需限制访问并规划用户隔离，特别是照片读写和付费试穿。

## 本地验证

使用 Node.js 22 或更高版本，在仓库根目录执行以下命令。

```sh
npm --prefix outfit-worker ci
node --test tests/pages.test.js outfit-worker/test/worker.test.js
npm --prefix outfit-worker run deploy -- --dry-run
```

页面测试模拟微信 API。后端测试通过 Neon 客户端生成 SQL，在 PGlite 内存数据库执行，模拟 COS 和 Aidge，无需生产凭据。最后一条只检查 Worker 打包。

真机回归时，重点检查相册选图、裁剪后重新框选、拖线与页面滚动、连续点保存、从仓库跳转试衣并补图、灵感长按转打分、试穿结果保存到相册。真实 AI 生成会消耗额度。

## 发布顺序

先部署 Worker，再更新小程序。新版首页和单品详情使用 `/api/records?summary=1` 和 `summary=wear`。历史列表支持 `day`、`month`、`color`、`garment_id` 组合筛选，按 `limit` 和 `offset` 分页。旧客户端可以继续用 `/api/records` 和 `/api/items` 路由。迁移完成的数据库通过 `outfit_meta` 中的 `schema` 标记跳过重复建表，后续修改表结构时需更新版本和迁移代码。

## 微信开发环境

1. 微信开发者工具打开 `miniprogram/` 目录（appid 见 `miniprogram/project.config.json`）
2. 详情 → 本地设置 → 勾选「不校验合法域名」（开发期直连第三方天气 API）
3. **正式发布前**需在 mp.weixin.qq.com → 开发管理 → 服务器域名，把以下域名加入 request 合法域名：
   - `outfit.tuqingyu.xyz`（自有后端）
   - `api.open-meteo.com`、`geocoding-api.open-meteo.com`（天气/地理编码）
   - `api.bigdatacloud.net`（逆地理解析城市名）
   - `ipwho.is`、`ipinfo.io`、`api.ip.sb`（IP 定位兜底）
   - 另把照片所在的 COS 桶域名 `<bucket>.cos.<region>.myqcloud.com` 加入 **downloadFile** 合法域名（灵感页「拿去打分」要下载原图；开发期勾了「不校验合法域名」可不管）
4. `wx.getLocation` 属隐私接口，需在小程序后台「隐私保护指引」中申报位置信息用途

## 自动上传

安装全局依赖 `npm install -g miniprogram-ci` 后，在 Windows 上运行 `powershell -ExecutionPolicy Bypass -File ci/install-git-hook.ps1` 安装本地钩子。加 `-Remove` 可卸载。安装脚本会保留已有的其他项目钩子。

`main` 分支 commit 后，post-commit hook 调 `ci/upload-miniprogram.js`（miniprogram-ci）把代码上传为开发版本，日志在 `ci/output/upload-on-commit.log`。上传私钥放 `ci/profiles/private.<appid>.key`（已 gitignore，不入库）。

手动上传：

```
node ci/upload-miniprogram.js --private-key-path ci/profiles/private.wxd40973d90aa34b31.key
```

## 后端部署

在 Cloudflare 配置 `DATABASE_URL`、`COS_SECRET_ID`、`COS_SECRET_KEY`，试穿另需 `AIDGE_ACCESS_KEY_ID` 和 `AIDGE_ACCESS_KEY_SECRET`。桶名、区域与路由见 `outfit-worker/wrangler.jsonc`。

```
cd outfit-worker && npm run deploy
```

## 对照的开源实现

- [微信官方小程序示例](https://github.com/wechat-miniprogram/miniprogram-demo/blob/5953806cf13ce8318dd02785e821f6856173135d/miniprogram/packageAPI/pages/page/navigator/navigator.js) 区分普通页面导航与 `switchTab`。这里用一次性参数把选中的单品交给目标页。
- [TDesign 小程序上传组件](https://github.com/Tencent/tdesign-miniprogram/blob/5bd8700489f4815d19543cc469100fdb83bff594/packages/components/upload/upload.ts) 对照选图、预览、禁用状态和失败反馈。
- [wardrobe-Go 的历史仓储](https://github.com/FlazeFy/wardrobe-Go/blob/f2c2221109b96fed79f9aec0b07b3438bbce69df/wardrobe/repositories/history_repository.go) 对照数据库层过滤与分页。这里按穿搭时间、单品和颜色筛选。
- [Neon Serverless 驱动](https://github.com/neondatabase/serverless/blob/f5efb67c5ddbb3ff7425d0d0b77cfdec4fc00d19/README.md#transaction) 对照 HTTP 事务批处理。统计查询共享快照，保存和更换单品时关联表与穿搭表一起提交。
