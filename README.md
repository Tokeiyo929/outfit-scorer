# 穿搭打分

仅提供原生 SwiftUI iPhone 应用，最低 iOS 17。客户端在 `ios/App`，使用 `outfit-worker` 的 Cloudflare Worker、Neon 数据库和腾讯 COS 存储。无需迁移已有记录。

## 开发与安装

在 Xcode 16 或更高版本打开 [App.xcodeproj](ios/App/App.xcodeproj)，选择 App scheme。项目使用 Swift 5 语言模式和文件系统同步组。新增 Swift 文件放入 `ios/App/App/`。真机运行需在 Signing & Capabilities 选择开发团队并配置可用的 Bundle ID。默认配置在 [App.xcconfig](ios/App/App.xcconfig)，服务地址在 [API.swift](ios/App/App/API.swift)。

推送到 main 的客户端或测试变更会启动 [iOS Actions](https://github.com/Tokeiyo929/outfit-scorer/actions/workflows/build-ios.yml)。运行通过后可在 Artifacts 下载 `outfit-unsigned-ipa`，解压后用自己的开发签名重签 IPA 再安装。工作流不会自动发布 Release 或部署后端。

## 使用

- 打开应用进入「灵感」。点右上角加号收藏穿搭图，点图片查看大图，点「试穿」直接进入试衣。也可以从大图或更多菜单选择「拿去打分」。
- 在「试衣」点左图换本人照片，点右图换灵感。没有可用的默认身材照时，自动选中最近一张穿搭照。也可长按历史记录选择「用这张照片试衣」。本人照片建议正面站立、从头到脚入镜。灵感图建议选择衣服清晰、无遮挡的单人照，截图先裁掉工具栏。
- 核对两张图后确认生成，消耗一次 AI 额度。Aidge 自动识别灵感图中的服装。生成后可切换对比效果、原照和灵感，点大图放大，点「保存效果」保存生成图。点「再试一套」保留本人照片，只换灵感。三图对比仅保留本次打开应用后最近一次生成的输入，其他记录可查看和保存效果。
- 在「试穿效果」点左上角垃圾桶，或在「最近试穿」长按缩略图，也可以在「试穿记录」左滑删除已完成或失败的记录。确认后会从共享记录中永久删除该条记录和生成图，保留身材照、灵感图和已保存至系统相册的照片。
- 在衣橱选照片和分类，按需填写品牌和备注。单品按品牌、颜色和分类显示与搜索。升级时，原单品名称并入备注，识别明确的品牌自动填入，原收纳位置字段移除。
- 打分时，在衣橱添加至少一件上衣（打底、毛衣或外套）和一条裤子。可从单品详情查看搭配历史或补照片。
- 打分页拍照或从相册选图，裁剪后拖动分界线识别上下装。点选部位后可在照片上取色。关联两件单品、自评并保存。天气按需授权定位或输入城市，由 Open-Meteo 提供。
- 历史支持按北京时间的日期或月份、颜色、单品组合筛选，点击记录编辑，右上角查看统计。
- 历史和灵感列表在五分钟内复用已加载的分页，支持下拉刷新。图片按对象路径缓存，内存预算 64 MiB，磁盘预算 192 MiB，磁盘条目超过七天后再次访问会重新下载。

**数据与隐私**　识色在设备端完成。保存照片会将压缩图上传到服务器。目前后端没有登录和用户隔离，所有访问者共享记录、单品、照片和试穿额度。确认试衣后，Worker 会把身材照和灵感图的签名地址发给阿里云 Aidge。请勿上传敏感照片，公开分发前应先配置访问控制。

使用新拍或从相册选择的本人照片生成时，服务端会在调用 Aidge 前将其设为共享默认照。选用历史照片不会更改默认照。

## 核心模块

[IdeaLibrary](ios/App/App/Inspiration/IdeaLibrary.swift) 管理收藏、分页和当前灵感，供首页和试衣选择器共用。[FittingRoom](ios/App/App/Fitting/FittingRoom.swift) 管理身材照、试穿记录、生成和结果。确认时使用同一份 TryOnRequest 核对照片路径。只读请求可切换备用域名，生成请求不会自动重试。

新增单品时，iOS 将 JPEG 压缩到 512 KiB 以内，向 `POST /api/items/upload` 申请限时凭证后直传腾讯云 COS。凭证限定对象路径、大小、Content-MD5 和类型，禁止覆盖。随后 `POST /api/items/complete` 核对照片长度、文件头并写入数据库，返回已保存的单品。两个元数据请求在连接中断时可切换一次备用域名。确认入库后才关闭编辑页，整次网络操作限制为 18 秒，同一页面内再次保存沿用原 `request_id`，数据库唯一索引防止重复创建。先部署 Worker，再安装客户端。

## 验证

在 macOS 仓库根目录运行核心回归和设备构建。

```sh
swiftc ios/App/App/{API,Models,Palette}.swift tests/CoreTests.swift -o /tmp/outfit-tests
/tmp/outfit-tests
xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Release -sdk iphoneos CODE_SIGNING_ALLOWED=NO
```

安装 Debug 版至已启动的模拟器后，执行 `bash tests/run_simulator_tests.sh <UDID>`。Debug 参数 `-autoTest` 执行进程内回归，`-autoSmoke` 巡访主页面和编辑页，使用 URLProtocol 拦截 API 和图片请求。CI 将截图和构建日志保存在 `iOS-diagnostics`。真实相机、照片权限、定位及付费试穿需要另行验证。

## 后端

Worker 只提供 JSON API，不托管网页。灵感和试衣接口分别使用 `/api/inspirations` 和 `/api/tryons`。穿搭和单品接口分别使用 `/api/records` 和 `/api/items`。打分页从 `/api/records?summary=1` 读取最近三套穿搭和 `today_count`。服务拒绝带 `Origin` 头的请求，未开启跨域访问。此限制不能替代身份验证。

使用 Node.js 22 或更高版本。数据库回归使用 PGlite，COS 与 Aidge 由测试替身提供。后端工作流只做测试与打包检查。

```sh
npm --prefix outfit-worker ci
node --test outfit-worker/test/worker.test.js
npm --prefix outfit-worker run deploy -- --dry-run
```

部署前在 Cloudflare 配置 `DATABASE_URL`、`COS_SECRET_ID`、`COS_SECRET_KEY`，试衣另需 `AIDGE_ACCESS_KEY_ID` 和 `AIDGE_ACCESS_KEY_SECRET`。桶名、区域与路由见 [wrangler.jsonc](outfit-worker/wrangler.jsonc)。在后端目录执行 `npm run deploy` 部署。
