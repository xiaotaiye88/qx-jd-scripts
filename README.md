# Quantumult X 京东脚本

在圈X（Quantumult X）上运行的京东自动化脚本集合，配合 BoxJs 使用。

## 功能一览

| 功能 | 类型 | 说明 |
|------|------|------|
| Cookie/Wskey 抓取 | rewrite 重写 | 打开京东 App 时自动抓取 `pt_key`+`pt_pin`+`wskey`，同步 BoxJs 本地存储（可选 ntfy 外推）|
| 积分换话费 | task 定时任务 | 京东「首页-赚话费」自动签到做任务，移植自 [6dylan6/jdpro](https://github.com/6dylan6/jdpro) 的 `jd_dwapp.js`（青龙版），经打包管线转换为圈X 单文件脚本 |
| 什么值得买签到 | rewrite + task | 打开什么值得买 App 自动抓取 Cookie 存 BoxJs，每天定时签到 + 领连续奖励 + 查会员信息。签名算法由抓包反推验证，见 [smzdm_checkin.README.md](smzdm_checkin.README.md) |
| 极氪签到 | rewrite + task | 打开极氪 App 自动抓取 Token 存 BoxJs，每天定时签到 + 领任务奖励 + 收集能量球。签名算法由 H5 前端 JS 逆向验证（SHA1），见 [zeekr_checkin.README.md](zeekr_checkin.README.md) |
| 京东试用领京豆 | task 定时任务 | 京东App「1分购/试用」频道页"领京豆"任务**全自动**领取（内嵌京东官方 h5st 5.3 lite SDK 逆向复刻签名，`qryH5BabelFloors` 查任务 + `common_do_task` 领取；Cookie 支持从青龙 JD_COOKIE 读取），见 [jd_trial_bean.README.md](jd_trial_bean.README.md) |
| 北京移动签到+网龄 | rewrite + task | 打开移动 App 自动抓凭证，每天定时签到；网龄成长计划检测当月 1GB 流量包，未领可全自动领取（短信验证码走 ntfy 读取，AES+RSA 加密接口由抓包逆向复刻），见 [bj10086.README.md](bj10086.README.md) |
| 中国联通签到+通通乡村 | rewrite + task | 打开联通 App 自动抓 Cookie 与 `onLine` 续期凭证，每天定时完成每日签到、月签礼、浏览任务及通通乡村（SSO 自动登录/签到/垃圾分类/任务/收球/充能收获），见 [unicom10010.README.md](unicom10010.README.md) |
| 拼多多果园(自研) | rewrite + task | 微信小程序打开多多果园自动抓 Cookie 与 `anti-token`，每天三餐时段定时领水、滴水壶、领达标任务、好友偷水及自动浇水，见 [pdd_manor.README.md](pdd_manor.README.md) |

## 快速开始

### 1. 添加任务订阅（推荐：画廊式）

圈X → 风车 → **任务** → 右上角 `+` → 粘贴（添加为"任务订阅"，可整体一键开启/关闭）：

```
https://raw.githubusercontent.com/xiaotaiye88/qx-jd-scripts/master/tasks/qx-jd-tasks.json
```

> 或用资源订阅方式（含 Cookie 抓包重写，一次导入全套）：
> ```
> https://raw.githubusercontent.com/xiaotaiye88/qx-jd-scripts/master/jd_scripts.conf
> ```

> 若 MITM 证书未配置过：圈X → 设置 → MITM → 生成证书 → 安装并信任证书。

### 2. 添加 BoxJs 订阅（可选，用于查看/手动配置）

圈X → BoxJs（或浏览器打开 boxjs.com / boxjs.net）→ 订阅 → 添加：

```
https://raw.githubusercontent.com/xiaotaiye88/qx-jd-scripts/master/boxjs/qx-jd.boxjs.json
```

### 3. 获取 Cookie（二选一）

- **自动（推荐）**：保持圈X 运行，打开京东 App 随便逛逛（触发 `api.m.jd.com` 请求即可）。抓包脚本会自动把 Cookie 写入 BoxJs 的 `CookiesJD`，任务脚本直接读取，无需手动复制。多账号自动按 `pt_pin` 去重更新。
- **手动**：BoxJs → 京东脚本 → 积分换话费 → 在 `CookieJD` 填写 `pt_key=xxx;pt_pin=xxx;`。
  ⚠️ 同一账号不要同时在 `CookiesJD` 和 `CookieJD` 里配置，会重复执行。

#### （可选）配置 ntfy 外推

如需将 Cookie/Wskey 推送到 ntfy.sh（方便电脑端同步），在 BoxJs 中设置 `JD_NTFY_TOPIC` 为你的 topic 名称（如 `mytopic`），脚本会推送到 `https://ntfy.sh/mytopic`。

不配置此项则仅 BoxJs 本地存储，不外推。

### 4. 运行

到点自动运行；也可在圈X → 风车 → 任务 中手动触发「积分换话费」查看日志。

## 仓库结构

```
├── jd_scripts.conf          # 圈X 资源订阅（京东 rewrite + task + mitm）
├── smzdm_scripts.conf       # 圈X 资源订阅（什么值得买签到）
├── zeekr_scripts.conf       # 圈X 资源订阅（极氪签到）
├── qx_jd_all.js             # Cookie/Wskey 抓取（频率控制 + BoxJs 同步 + 可选 ntfy）
├── qx_jd_cookie.js          # 旧版 Cookie 抓取（保留）
├── qx_jd_wskey.js           # 旧版 Wskey 抓取（保留）
├── boxjs/
│   └── qx-jd.boxjs.json     # BoxJs 订阅（含什么值得买/极氪签到配置）
├── tasks/
│   └── qx-jd-tasks.json     # 圈X 任务画廊订阅（fmz200 同款格式）
├── scripts/
│   ├── jd_dwapp.qx.js       # 积分换话费打包产物（自动生成，勿手改）
│   ├── smzdm_checkin.qx.js  # 什么值得买签到（抓 Cookie + 定时签到合一）
│   └── zeekr_checkin.qx.js  # 极氪签到（抓 Token + 定时签到/领奖/收能量合一）
├── src/
│   └── prelude.js           # 圈X 兼容层（CommonJS/process/crypto/got/axios 垫片）
└── tools/
    ├── build.js             # 打包管线：上游青龙脚本 → 圈X 单文件
    └── smoke-test.js        # Node 模拟圈X 环境的冒烟测试
```

## 移植原理（给好奇的人）

青龙脚本跑在 Node.js 上，圈X 是 JavaScriptCore 沙箱：无 `require`、无 Node 内置模块。
本仓库的做法是 `src/prelude.js` 在圈X 里重建了一个最小 Node 兼容层：

- **CommonJS 注册表**：把上游混淆依赖（`dylib/dyland/dylanx/dylans`）和 `crypto-js` 原样包成惰性模块；
- **垫片**：`process`/`path`/`Buffer`/`crypto`（用 crypto-js 实现）、`got`/`axios` 子集（桥接到 `$task.fetch`）；
- **桩**：`https`/`https-proxy-agent`/`fs`/`tough-cookie`/青龙专属的 `sendNotify`/`jdCookie`/`proxy.js`（圈X 分支不会执行，防御性提供）。

主脚本内嵌的 `Env` 类本身就支持圈X，打包时只需保证 `typeof module === 'undefined'`，
脚本就会走它原生维护的圈X 代码分支（`$task.fetch` 发请求、`$prefs` 读 Cookie、`$notify` 通知）。

## 更新上游

上游 jdpro 更新后（京东签名 h5st 会不定期失效，上游会跟进），重新打包：

```bash
PROXY=http://192.168.0.235:7890 node tools/build.js --refresh
node tools/smoke-test.js   # 冒烟测试
```

然后 commit + push，圈X 端无需任何操作（每次运行拉取最新脚本）。

## 免责声明

- 仅供学习交流，请于下载后 24 小时内删除，勿用于商业用途。
- 使用本脚本产生的任何账号风险（包括但不限于黑号、封号）由使用者自行承担。
- 脚本 Cookie 仅存储在你本机圈X 的 BoxJs 中；若启用 ntfy 外推，请自行保管 topic 名称，避免泄露。

## 致谢

- 上游脚本：[6dylan6/jdpro](https://github.com/6dylan6/jdpro)
- 跨平台 Env 设计：chavyleung / lxk0301 等前辈
- 图标：[Orz-3/mini](https://github.com/Orz-3/mini)

---

## 喜马拉雅 Mac 客户端会员解锁

适配 Mac 端 Quantumult X，解锁喜马拉雅 Mac 客户端 (Electron) 的 VIP 音频。

### 原理

Mac 客户端走 PC 接口 (`www.ximalaya.com/mobile-playpage/track/v3/baseInfo` + `pc.ximalaya.com/simple-revision-for-pc/play/v1/audio`)，与 iOS 的 v4 接口不同。`ximalaya_mac.js` 动态加载 [WeiGiegie/666](https://github.com/WeiGiegie/666) 的 `ximalaya.js` 解析引擎，复用其共享会员 Cookie 解析出真实 VIP 音频地址，并改写进 Mac 端响应。

### 订阅方式 (推荐)

Quantumult X → 设置 → 配置文件 → 资源订阅 → 添加 rewrite 订阅：

```
https://raw.githubusercontent.com/xiaotaiye88/qx-jd-scripts/master/ximalaya_mac.conf
```

该配置包含全部 rewrite 规则 + MitM hostname，一次订阅即可。需确保 MitM 开启且已信任 QX 证书。

### 手动配置方式

在 `default.conf` 的 `[rewrite_local]` 中添加：

```
^https?:\/\/www\.ximalaya\.com\/mobile-playpage\/track\/v3\/baseInfo url script-response-body https://raw.githubusercontent.com/xiaotaiye88/qx-jd-scripts/master/ximalaya_mac.js
^https?:\/\/pc\.ximalaya\.com\/simple-revision-for-pc\/play\/v1\/audio url script-response-body https://raw.githubusercontent.com/xiaotaiye88/qx-jd-scripts/master/ximalaya_mac.js
```

`[mitm]` hostname 需包含 `pc.ximalaya.com, www.ximalaya.com, *.ximalaya.com, *.xmcdn.com`。

### 注意事项

- 依赖 WeiGiegie 的共享会员账号 (Cookie)，账号过期后需等待上游更新。
- 首次解析需下载引擎 + CryptoJS 约 500KB，稍慢，之后有缓存会加快。

## 北京移动签到 + 网龄成长计划

适配**北京移动**：「签到赢好礼」每天自动签到；「网龄成长计划」检测当月 1GB 流量包，配合 ntfy 短信转发可全自动领取（领取接口的 AES-ECB + RSA 加密方案由 H5 前端 JS 逆向复刻）。凭证全部由 rewrite 钩子在打开 App 页面时自动捕获。

### 快速开始

1. 重写订阅（抓凭证必需）：
   ```
   https://raw.githubusercontent.com/xiaotaiye88/qx-jd-scripts/master/bj10086.conf
   ```
2. 任务订阅（每天 9:00 签到 + 每 15 分钟凭证接力）：
   ```
   https://raw.githubusercontent.com/xiaotaiye88/qx-jd-scripts/master/tasks/bj10086-tasks.json
   ```
3. BoxJs 订阅（自动领取时读短信验证码，需要）：
   ```
   https://raw.githubusercontent.com/xiaotaiye88/qx-jd-scripts/master/boxjs/bj10086.boxjs.json
   ```
   在「北京移动签到」里填入 ntfy 主题地址（需与手机短信转发目标主题一致）。⚠️ ntfy 主题名即读取密码，请用随机长主题名。
4. 开着圈X打开中国移动 App 的签到页和网龄页各一次，激活凭证。

详见 [bj10086.README.md](bj10086.README.md)。
