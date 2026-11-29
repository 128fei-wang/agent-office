# The Floor · M5 真机目检清单

> 目标：30 分钟内过完 Chrome/Safari × dom/pixi × 桌面/手机，确认 M5 可以打 tag。
> 只做人工目检，不改代码。发现问题记到最后一节，不要当场修。
> 参考：`docs/THE_FLOOR.md`（默认 dom、pixi 可选、reduced-motion 回 DOM）。

## 0. 前置（2 分钟）

- [ ] 在仓库根目录跑 `./start.sh`；确认输出 `AGENT OFFICE http://127.0.0.1:5173` 和 `bridge http://127.0.0.1:8787`
- [ ] Chrome 打开 `http://127.0.0.1:5173/?renderer=dom`，页面加载到办公室，顶部显示 DAY 1
- [ ] 同机 Safari 打开同一 URL，页面加载到办公室
- [ ] 两个浏览器 DevTools/Web Inspector 的 Console 均为 0 error（warning 可忽略）
- [ ] 记录环境：macOS 版本、Chrome 版本、Safari 版本、机器型号

## 1. 8 组矩阵（每组只看“办公室是否正常”）

| # | 浏览器 | renderer | 视口 | URL | 期望 | 证据 |
|---|---|---|---|---|---|---|
| 1 | Chrome | dom | 1440×900 | `/?renderer=dom` | 0 canvas；DOM 办公室可见；6 agent | 截图 |
| 2 | Chrome | pixi | 1440×900 | `/?renderer=pixi` | 1 canvas；办公室由 Pixi 渲染；6 agent | 截图 |
| 3 | Safari | dom | 1440×900 | `/?renderer=dom` | 同 1 | 截图 |
| 4 | Safari | pixi | 1440×900 | `/?renderer=pixi` | 同 2 | 截图 |
| 5 | Chrome | dom | 390×844 dpr2 | `/?renderer=dom` | 无横向滚动；stage 适配宽度；侧栏可滚 | 截图 |
| 6 | Chrome | pixi | 390×844 dpr2 | `/?renderer=pixi` | 1 canvas；无横向滚动；stage 适配 | 截图 |
| 7 | Safari | dom | 390×844 dpr2 | `/?renderer=dom` | 同 5 | 截图 |
| 8 | Safari | pixi | 390×844 dpr2 | `/?renderer=pixi` | 同 6 | 截图 |

- [ ] 8 组矩阵全部通过；把截图存到 `docs/screenshots/the-floor/`（命名见第 6 节）
- [ ] 手机视口下：没有元素超出右边界；底部输入框弹键盘时不被遮住
- [ ] pixi 组：canvas 在 `.stage` 内，DOM 的 office/char/ambience 三层为 `display:none`
- [ ] dom 组：页面内 `document.querySelectorAll('canvas').length === 0`（可在 Console 跑）

## 2. 桌面交互（5 分钟）

- [ ] 点击一个角色：inspector 打开，角色高亮；dom/pixi 两种模式都一致
- [ ] pixi 模式：点击空白复位；再次点击角色仍能选中（hitTest 没偏移）
- [ ] 选中角色后镜头推近（pixi）；点空白或 reset 后回到 1.0×
- [ ] 左侧 Team、右侧 Sprint Board、底部 Live Feed 滚动正常；切 tab 不丢状态
- [ ] 切换 `?renderer=dom` ↔ `?renderer=pixi`：不白屏、不出现第二个 canvas、选中态保留
- [ ] Console 无 `WebGL context lost` 反复刷屏；无未捕获异常

## 3. 5 个 moments（8 分钟；可用 dev 页补）

真实 demo 节奏不保证 30 分钟内全出现；每个 moment 至少用 `dev-pixi-m3.html` 显式看一次。

- [ ] dispatch：任务下发 → 从 Sprint Board 到 agent 的光束 + 移动点
- [ ] done：任务完成 → 冲击波环 + 数据碎片
- [ ] blocked：任务阻塞 → 红色全屏闪一下（不是长期红屏）
- [ ] merge：全部任务完成 → `MERGED` 印章 + 暖光
- [ ] celebrate：sprint 收工 → `SHIP IT` 印章 + 三连爆
- [ ] 每个 moment 只触发一次；同一任务重复 sync 不重放
- [ ] `?fx=off`：5 个 moment 全部不出现，办公室仍正常

## 4. 降级与开关（5 分钟）

- [ ] `?renderer=pixi` 下，强制 WebGL 不可用（Chrome `chrome://flags` 禁用 WebGL，或 Safari Develop 菜单禁用 WebGL）→ 自动回 DOM，0 canvas，不崩
- [ ] `localStorage["agent-office.renderer.v1"]="pixi"` 后打开无参数 URL → 进 pixi；改成 `pixi2`/`__proto__` → 回 dom 并清空
- [ ] `?renderer=dom` 只影响当前 URL，不写 localStorage（刷新后仍按已存值）
- [ ] 系统开启“减少动态效果”后打开 `?renderer=pixi` → 回 DOM（reduced-motion 强制 DOM），无镜头推近
- [ ] reduced-motion 下 fx 即时/不播放；`?fx=off` 与 reduced-motion 可叠加
- [ ] 页面切到后台 10s 再回来：不卡死、不一次性补播大量 fx

## 5. 真机 30s FPS（5 分钟）

在 Chrome 和 Safari 的 Console 各跑一次（先切到 pixi；dom 也记一次作对照）：

```js
let n = 0, t0 = performance.now(), last = t0, seg = [];
function f(t) {
  n++;
  if (t - last >= 5000) { seg.push(Math.round(n * 1000 / (t - last))); n = 0; last = t; }
  if (t - t0 < 30000) requestAnimationFrame(f);
  else console.log("segments(5s):", seg, "avg:", Math.round(seg.reduce((a,b)=>a+b,0)/seg.length));
}
requestAnimationFrame(f);
```

- [ ] Chrome pixi：6 段 FPS 记录：____ / ____ / ____ / ____ / ____ / ____；avg ____
- [ ] Chrome dom：avg ____（对照）
- [ ] Safari pixi：6 段记录：____ / ____ / ____ / ____ / ____ / ____；avg ____
- [ ] 每段 ≥55；30s 内无持续下降；若某段低，附一句后台负载/热降频说明
- [ ] 同时记录：机器是否接电源、是否开录屏、是否有其他 GPU 任务

## 6. 证据清单

- [ ] 8 张矩阵截图：`{chrome,safari}-{dom,pixi}-{desktop,mobile}.png`
- [ ] 5 个 moments 截图或 5s 录屏（至少 dispatch/merge/celebrate）
- [ ] 4 份 FPS 记录（Chrome pixi/dom、Safari pixi/dom）
- [ ] 两份 Console 截图（Chrome/Safari，0 error）
- [ ] 一份 Network 截图：无远程请求（只有 127.0.0.1）
- [ ] 问题记录：截图 + URL + 操作步骤 + 期望/实际

## 7. 判定与回填

| 项 | 结果 | 证据 |
|---|---|---|
| 8 组矩阵 | pass / fail | 截图目录 |
| 桌面交互 | pass / fail | 备注 |
| 5 moments | pass / fail | 截图/录屏 |
| fallback/开关 | pass / fail | 备注 |
| Chrome pixi 30s | avg ____ | 6 段 |
| Safari pixi 30s | avg ____ | 6 段 |
| Console 0 error | pass / fail | 截图 |

通过标准（全部满足才 tag）：
- 8 组矩阵无白屏、无横向溢出、无第二个 canvas；
- 5 个 moments 在 dev 页全部可复现，真实 demo 至少看到 dispatch/merge；
- fallback 生效，`?fx=off`/reduced-motion 生效；
- Chrome/Safari 真机 30s 每段 ≥55，Console 0 error；
- 截图/FPS/问题记录齐全。

## 8. 已知限制（不重复当 bug）

- Headless SwiftShader 的 30s FPS 曾因逐帧重绘制静态 bg/room 图层而下降；已用 `cacheAsBitmap` 烘焙静态图层修复（headless full-step ~90 fps 稳定）。真机 GPU 数字仍须按第 5 节记录。
- 默认仍是 DOM；pixi 是 opt-in，不要求默认开启。
- 手机端新建任务表单在 M5 已有独立改动；若与 the-floor 同时出现，先记录再判断归属。

## 9. 问题记录模板

```
[编号] 浏览器/版本 | renderer | 视口 | URL
操作：
期望：
实际：
证据：截图/录屏路径
严重度：blocker / major / minor
```
