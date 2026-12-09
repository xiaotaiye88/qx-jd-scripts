# 中国联通（10010）全自动活动脚本

基于中国联通 App 抓包 HAR 逆向整理，在 **Quantumult X** 上实现凭证自动续期、每日签到、月签有礼、签到页每日任务以及「通通乡村」全套活动自动化（同时提供电脑 / 青龙面板 Python 版）。

---

## 一、支持活动与接口清单

| 模块 | 覆盖接口 / 功能 | 奖励与说明 |
| :--- | :--- | :--- |
| **Cookie 自动续期** | `POST /mobileService/onLine.htm` | 使用 App 捕获的 `token_online` 表单自动刷新 `ecs_token` 等登录态 Cookie，并接力更新下一次 `token_online` |
| **每日签到** | `getContinuous` + `daySign` + `getIntegral` | 每日自动签到、统计连签天数与最新积分 |
| **月签有礼** | `floor/getMonthSign` + `task/getTaskReward?taskType=30` | 自动检测连续 3 个月阶段月签礼（`taskStatus=1`），达标自动领取话费红包 |
| **签到页每日任务** | `task/taskList?type=0,1` → `completeTask` → `getTaskReward` | 自动完成浏览/逛逛类任务并领取话费红包（如 `+0.03元` 等） |
| **通通乡村 SSO 登录** | `ttGame` → `woauth2/login` → `openPlatLineNew` → `callback` → `user/v1/login` | 复用 `.10010.com` Cookie 自动完成 4 跳 OAuth2 授权登录，无需单独抓 `epay.10010.com` 凭证 |
| **通通乡村活动** | `sign/signIn`、垃圾分类 `user/v1/start`→`finish`、`task/do`→`finish`、`recordAward`、`plant/v1/harvest`、`plant/v1/charge` | 每日签到、垃圾分类小游戏（+50g 碳能量）、互动任务、收悬浮球、成熟作物收获及多余碳能量自动充能 |

---

## 二、快速开始（Quantumult X）

### 1. 添加重写订阅（抓凭证必需）

圈X → 风车 → **重写** → 订阅 `+`：

```
https://raw.githubusercontent.com/xiaotaiye88/qx-jd-scripts/master/unicom10010.conf
```

> 需开启圈X MITM 并信任证书；`hostname` 已包含在 conf 内：`loginxx.10010.com, m.client.10010.com, activity.10010.com, act.10010.com`

### 2. 添加任务订阅

圈X → 风车 → **任务** → 订阅 `+`：

```
https://raw.githubusercontent.com/xiaotaiye88/qx-jd-scripts/master/tasks/unicom10010-tasks.json
```

含一条每日定时任务：`联通签到与通通乡村`（默认每天 `08:15`，可在圈X中任意调整时间，也支持随时手动运行）。

### 3. 添加 BoxJs 订阅（可选，开关配置）

BoxJs → 订阅 → 添加：

```
https://raw.githubusercontent.com/xiaotaiye88/qx-jd-scripts/master/boxjs/unicom10010.boxjs.json
```

支持按需开启/关闭：
- `执行签到页每日任务`（默认开启）
- `执行通通乡村活动`（默认开启）
- `通通乡村自动充能与收获`（默认开启）

### 4. 激活凭证

开着圈X（Proxy + MITM 开启），打开 **中国联通 App** 并进入一次 **「签到」** 页面：
- 首页启动的 `onLine.htm` 请求会自动捕获 `token_online`（弹窗提示「已捕获自动续期凭证」）；
- 签到页请求会自动捕获完整 Cookie（弹窗提示「已更新 Cookie」）。

之后即可在圈X → 任务 中手动运行一次 **「联通签到与通通乡村」** 验证效果。

---

## 三、电脑 / 青龙面板命令行版（可选）

仓库内同时提供了独立 Python 脚本 [tools/unicom10010_checkin.py](tools/unicom10010_checkin.py)（仅依赖 `requests`）：

```bash
pip install requests
# 基本运行（传入包含 ecs_token 的 Cookie）
python tools/unicom10010_checkin.py --cookie "ecs_token=xxx; c_mobile=xxx; ..."

# 附带 onLine.htm 续期表单体
python tools/unicom10010_checkin.py --cookie "..." --online-body "token_online=..."

# 只读检查（不执行签到、完成任务或充能）
python tools/unicom10010_checkin.py --cookie "..." --dry-run

# 关闭通通乡村充能或输出 JSON
python tools/unicom10010_checkin.py --cookie "..." --no-charge --json
```

也支持通过环境变量 `UNICOM_COOKIE`、`UNICOM_ONLINE_BODY`、`UNICOM_IMEI` 传参。
