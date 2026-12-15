# 终末地 × 喵斯快跑 第2集（网页可玩版）

纯静态网页，没有后端。由 `节奏天国/tools/build_web.py` 生成，改了游戏后重新跑一遍再上传。

## 部署到 GitHub Pages
1. 在 GitHub 新建一个公开仓库（名字随意，比如 `endfield-musedash`）。
2. 把本文件夹里的**全部内容**（包括隐藏的 `.nojekyll`）放进仓库根目录并推送：
   ```
   git init && git add . && git commit -m "ep2" && git branch -M main
   git remote add origin https://github.com/<用户名>/<仓库名>.git && git push -u origin main
   ```
3. 仓库 Settings → Pages → Source 选 `Deploy from a branch`，分支 `main`、目录 `/ (root)`，保存。
4. 一两分钟后打开 `https://<用户名>.github.io/<仓库名>/` 就能玩。

## 本地试
```
npx http-server -p 8780
```
然后打开 http://localhost:8780/ 。不要直接双击 html 打开（file:// 下浏览器禁止读取音频和图表）。

## 操作
电脑：开始后先进选人界面，← / → 切换角色，Enter 开始。F / D / ↑ 打上，J / K / ↓ 打下，连打狂按，长按按住，没音符时按也会出招。Esc / P 或右上角按钮暂停；血量见底判失败。

手机：横屏玩（会自动全屏）；左手按左半屏 = 上，右手按右半屏 = 下，屏幕两下角有按钮提示；右上角暂停。
网址参数：`&offset=毫秒` 校准延迟，`&auto` 自动演示，`&from=秒` 从中间开始。
