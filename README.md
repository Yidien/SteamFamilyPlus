# Steam 家庭库标记 Plus

在 Steam 商店浏览游戏时，查看家庭组里谁拥有它、能否共享。支持按成员和共享状态筛选库存、搜索中英文游戏名与 AppID，以及查看 Steam 好评率、评级和评测数量。

**[安装油猴脚本](https://raw.githubusercontent.com/Yidien/SteamFamilyPlus/main/SteamFamilyPlus.user.js)** · [反馈问题](https://github.com/Yidien/SteamFamilyPlus/issues)

## 使用

1. 安装 [Tampermonkey](https://www.tampermonkey.net/)，点击上方安装链接并确认。若已安装原版，请先停用原版，避免重复标记。
2. 登录 [Steam 商店](https://store.steampowered.com/)，点击右下角「家庭库」→「立即同步」。需已加入 Steam 家庭。
3. 选择「查看全部库存」或成员旁的「查看游戏」。可自定义本地备注，留空恢复昵称。点击游戏名进入商店，也可直达玩家评测和 SteamDB。

## 数据与权限

- 使用商店现有登录会话读取 Steam 家庭组信息，无需填写密码、令牌或 API Key。库存、成员名字、备注和评分缓存在脚本管理器中。默认在访问商店且缓存满 24 小时后同步库存。
- 脚本通过 `GM_xmlhttpRequest` 匿名访问 `api.steampowered.com`，分批提交游戏 AppID、语言、地区等参数补全简中名称和全语言评测，不向项目作者发送库存。打开商店页面时可在后台继续处理，评测通常缓存 7 天。
- 其乐社区标记默认关闭。开启后，相关页面会显示家庭库标记，提示页可能显示成员昵称。SteamDB 仅在点击链接时打开。
- 不可共享项仅限 Steam 家庭接口返回的记录，不代表每位成员的完整个人库存。贡献条不计入不可共享项。没有中文名时保留原名，缺少评分不计作零分。

## 来源与许可

基于 Cliencer Goge 的 [Steam 家庭库已有游戏标记 1.32](https://greasyfork.org/zh-CN/scripts/491817) 改写。此独立版本重构了同步、标记与缓存逻辑，增加成员筛选、共享状态和商店评测。按 [GNU GPL v3.0](LICENSE) 发布，不提供担保。非 Steam 官方产品。
