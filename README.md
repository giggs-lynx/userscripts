# userscripts

個人用的 [Tampermonkey](https://www.tampermonkey.net/) / [Violentmonkey](https://violentmonkey.github.io/) 使用者腳本集合。每支腳本放在各自的子資料夾，附自己的說明。

## 腳本列表

| 腳本 | 說明 | 安裝 |
|------|------|------|
| [104-elearning-helper](./104-elearning-helper) | 104 企業學習平台課程助手：批次完課影片／教材、測驗全自動解題 | [安裝](https://raw.githubusercontent.com/giggs-lynx/userscripts/main/104-elearning-helper/104-autocomplete.user.js) |

## 安裝方式（共通）

1. 瀏覽器先裝 [Tampermonkey](https://www.tampermonkey.net/)（或 Violentmonkey）。
2. 點上表的「安裝」連結（`*.user.js` 的 raw 連結），擴充套件會跳出安裝畫面，按安裝即可。
3. 之後作者更新時，Tampermonkey 會依腳本內的 `@updateURL` 自動提示更新。

## 開發備註

- 每支腳本是獨立的 `*.user.js`，無建置步驟；直接編輯後存檔即可。
- 語法檢查：`node --check path/to/xxx.user.js`。
- ⚠️ **不要把抓包檔（`*.har`、另存的 `*.html`）commit 進來**——裡面可能含登入 token / cookie。`.gitignore` 已預設排除，但請自行留意。

## License

[MIT](./LICENSE)
