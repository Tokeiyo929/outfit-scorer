# 穿搭打分

仅提供原生 SwiftUI iPhone 应用，最低 iOS 17。客户端在 `ios/App`，使用 `outfit-worker` 的 Cloudflare Worker、Neon 数据库和腾讯 COS 存储。无需迁移已有记录。

## 开发与安装

在 Xcode 16 或更高版本打开 [App.xcodeproj](ios/App/App.xcodeproj)，选择 App scheme。项目使用 Swift 5 语言模式和文件系统同步组。新增 Swift 文件放入 `ios/App/App/`。真机运行需在 Signing & Capabilities 选择开发团队并配置可用的 Bundle ID。默认配置在 [App.xcconfig](ios/App/App.xcconfig)，服务地址在 [API.swift](ios/App/App/API.swift)。

从 [最新 Release](https://github.com/Tokeiyo929/outfit-scorer/releases/latest) 下载 [OutfitScorer.ipa](https://github.com/Tokeiyo929/outfit-scorer/releases/latest/download/OutfitScorer.ipa)，用自己的开发签名重签后安装。

推送到 main 的客户端或测试变更会启动 [iOS Actions](https://github.com/Tokeiyo929/outfit-scorer/actions/workflows/build-ios.yml)。main 上的自动和手动构建通过测试后，[发布流程](https://github.com/Tokeiyo929/outfit-scorer/actions/workflows/release-ios.yml) 会将同一份 IPA 发布到 `ipa-构建号`，不部署后端。补发时在发布流程中填写原 iOS 运行网址末尾的数字 ID，原始构建产物需仍在有效期内。

## 使用

- 首次打开输入机主手机号和六位短信验证码。验证码 5 分钟有效，登录会话保存在本机钥匙串。在新设备上登录后，旧设备需重新验证手机号。
- 登录后进入「灵感」。同一页上方显示最近三张试穿效果，点「全部记录」在原地展开，下方是收藏的穿搭。两组图片都支持下拉刷新。灵感和试穿记录以图片为主，不显示日期。
- 点右上角加号收藏灵感。点图片查看完整穿搭，点右上角垃圾桶删除，也可以长按灵感缩略图删除。删除灵感会保留试穿效果、身材照和手机相册里的照片。
- 从灵感卡片或大图点「试穿」，弹窗右侧是选中的穿搭，点左图更换本人照片。没有可用的默认照时自动选择最近一张穿搭照。建议正面站立、从头到脚入镜，灵感图选衣服清晰、无遮挡的单人照。
- 核对照片后点「确认试穿」，GPT Image 2 会依据灵感图中的整套服装编辑本人照片。生成期间可关闭弹窗，在试穿记录中查看结果。
- 试穿记录右下角的小图是对应的灵感。打开效果后点下方缩略图即可对照，灵感已删除时仅保留效果。最近一次生成还可在本次打开应用期间对照本人原照。试穿效果自动归入试穿记录，不写入手机相册。
- 长按效果图或在效果详情点垃圾桶可删除记录，失败的记录可以直接点旁边的垃圾桶。删除试穿记录不会影响身材照或灵感图。
- 在衣橱选照片和分类，按需填写品牌和备注。单品按品牌、颜色和分类显示与搜索。升级时，原单品名称并入备注，识别明确的品牌自动填入，原收纳位置字段移除。
- 打分时，在衣橱添加至少一件上衣（打底、毛衣或外套）和一条裤子。可从单品详情查看搭配历史或补照片。
- 打分页拍照或从相册选图，裁剪后拖动分界线识别上下装。点选部位后可在照片上取色。关联两件单品、自评并保存。天气按需授权定位或输入城市，由 Open-Meteo 提供。
- 历史支持按北京时间的日期或月份、颜色、单品组合筛选，点击记录编辑，右上角查看统计。
- 穿搭历史、灵感和试穿记录在五分钟内复用已加载的分页，支持下拉刷新。图片按对象路径缓存，内存预算 64 MiB，磁盘预算 192 MiB，磁盘条目超过七天后再次访问会重新下载。

**数据与隐私**　识色在设备端完成。保存照片会将压缩图上传到服务器。仅开放给已验证的机主。确认试穿后，Worker 从 COS 读取两张图片，通过配置的中转服务发送给 GPT Image 2。模型凭证仅由 Worker 使用，客户端不接触。不要分享 COS 签名链接，已签发的链接在过期前仍可使用。

使用新拍或从相册选择的本人照片生成时，服务端会在调用生图服务前将其设为共享默认照。选用历史照片不会更改默认照。

## 核心模块

[IdeaLibrary](ios/App/App/Inspiration/IdeaLibrary.swift) 管理收藏、分页和当前灵感。[FittingRoom](ios/App/App/Fitting/FittingRoom.swift) 管理身材照、试穿记录、生成和结果。确认时使用同一份 TryOnRequest 核对照片路径。只读请求可切换备用域名，生成请求不会自动重试。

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

使用 Node.js 22 或更高版本。数据库回归使用 PGlite，登录、COS 与生图服务由测试替身提供。试穿测试还通过 Miniflare 在 workerd 中验证读取照片、双图编辑、存图及拒绝跳转。后端工作流只做测试与打包检查。

```sh
npm --prefix outfit-worker ci
npm --prefix outfit-worker test
npm --prefix outfit-worker run deploy -- --dry-run
```

部署前在 Cloudflare 配置 `DATABASE_URL`、`COS_SECRET_ID`、`COS_SECRET_KEY`，试穿凭证通过 Wrangler 的 secret put 命令从标准输入写入 `TRYON_IMAGE_KEY`。不得放入配置文件、客户端、构建参数或日志。桶名、区域与路由见 [wrangler.jsonc](outfit-worker/wrangler.jsonc)。在后端目录执行 `npm run deploy` 部署。

登录通过跨 Worker 绑定调用同一 Cloudflare 账户下 `aigf-bridge` 的 `OwnerLogin` Durable Object。穿搭使用独立实例，沿用机主白名单和短信服务，不共享登录令牌。发送与验证接口为 `POST /api/auth/send` 和 `POST /api/auth/verify`，每分钟最多发一次，每 24 小时最多 5 次。除健康检查和这两个入口外，业务请求均须通过服务端会话校验。登录有效期 180 天，支持 `POST /api/auth/logout` 撤销。
