/* ============================================================
   mock-api-live.js · 真实后端接线层（Layer L）
   ------------------------------------------------------------
   定位：**增量层**，在 mock-api.js 之后加载。它不改 mock-api.js 一行。

   注意：【2026-10-04 阶段四·生产化改造】**默认已切换为「接真实后端」**。
      原因：本目录即将部署为生产前端，「默认沙盒」等于部署了也没接后端
      （任何人任何密码都能进 + 看 mock 假数据）。故把默认值反转。

   开关（任一，优先级从高到低）：
     1. URL ?sandbox=1            -> 本次**退回沙盒**（内存演示，供离线演示/验收脚本）
     2. URL ?live=1               -> 本次强制接真实（显式确认，等价默认）
     3. localStorage.etrainLive   -> '1' 真实 / '0' 沙盒（长期偏好，覆盖默认）
     4. window.ETRAIN_LIVE        -> true 真实 / false 沙盒（代码里显式指定）
     5. 以上都无                  -> **默认 = 真实后端**（生产行为）

   注意： 验收脚本注意：10 个依赖沙盒（`protoRole` 直切视角）的脚本**必须带 `?sandbox=1`**，
      否则会走真实登录、拿不到 mock 会话。已在各脚本 BASE 里改好。

   做什么：
     A. 会话层：login(工号,密码) -> 存 token -> data -> 覆写 MOCK.DB（真实数据）
     B. 写路径：把 MOCKAPI 上的 mockXxx 换成真实 api(action) 调用（签名不变）
   不做什么：
     · 不动页面代码（html / ui.js / app.js 一行不改）
     · 不动 mock-api.js（保留为演示/离线回退）
     · 不删任何业务规则（判定仍走 mock-data.js 的纯函数，与后端同源）

   注意： 真实数据红线：接线后的验证一律自建临时账号，绝不碰线上真实账号。
   注意： 阈值/撤销认证/转移徒弟 三个缺口按用户 2026-10-04 决策处理：
       1. 撤销认证 = 前端去掉按钮（本层不提供实现）
       2. 改阈值   = 前端去掉入口（本层不提供实现）
       3. 转移徒弟 = 真实调 adminTransferTrainee（平台 bug 未解，UI 标注暂不可用）
   ============================================================ */

/* ---------- 配置 ---------- */
const LIVE = {
  enabled: false,
  /* api 地址解析（2026-10-05 轻量服务器托管改造）：
     1) window.ETRAIN_API 显式指定，优先级最高
     2) URL ?api= 显式指定
     3) CloudBase 托管域（*.tcloudbaseapp.com / *.tcloudbase.com）、本机调试
        （localhost / 127.0.0.1，验收脚本依赖）、file:// 协议：跨域直连云函数（原行为不变）
     4) 其余 http/https 来源（轻量服务器 IP、未来自有域名）：同源 /etrain，
        由该源的反向代理转发到云函数。原因：CloudBase 云接入的 CORS 按来源放行
        （2026-10-05 实测：IP origin 预检被拒；tcloudbaseapp 域与 localhost 正常放行），
        同源请求不走 CORS，一劳永逸。代理配置在轻量服务器 /etc/caddy/Caddyfile。 */
  apiUrl: (function(){
    if(window.ETRAIN_API) return window.ETRAIN_API;
    const q = new URLSearchParams(location.search).get('api');
    if(q && (location.hostname==='localhost' || location.hostname==='127.0.0.1' || location.protocol==='file:')) return q;
    const h = location.hostname;
    const tcb = /(^|\.)tcloudbase(app)?\.com$/.test(h);
    const local = (h === 'localhost' || h === '127.0.0.1');
    const http = (location.protocol === 'http:' || location.protocol === 'https:');
    /* 2026-10-06 GitHub Pages / 自有域：函数端已自行应答 CORS（etrain-api corsHeaders），
       走跨域直连云函数。同源 /etrain 反代只存在于轻量服务器，这两类来源没有。 */
    const external = /(^|\.)github\.io$/.test(h) || /(^|\.)xhykt\.work$/.test(h);
    return (http && !tcb && !local && !external)
      ? '/etrain'
      : 'https://micheal-enviorment1-d0bh1b0787c0.service.tcloudbase.com/etrain';
  })(),
  token: null,
  user: null,
  lastError: null
};
(function initLiveFlag(){
  const qs = new URLSearchParams(location.search);
  const q = qs.get('live'), sandbox = qs.get('sandbox');
  /* 【2026-10-09 P0-1】正式域名上 localStorage 残留不得再决定模式：
     - ?live=1 仍写偏好 '1'（显式确认真实，无副作用）。
     - ?sandbox=1 / ?live=0 只在**本次页面**生效，不再写 localStorage '0'
       （旧逻辑点一次沙盒=该浏览器此后打开正式域名一直静默沙盒，用户毫不知情）。
     - localStorage '0' 残留：仅开发环境（localhost/file:）仍生效（8099 验收脚本依赖）；
       正式域名忽略并顺手清掉（自愈），回落默认真实后端。 */
  const host = location.hostname;
  const devEnv = (host === 'localhost' || host === '127.0.0.1' || location.protocol === 'file:');
  if(!devEnv){ LIVE.enabled = true; return; }
  if(q === '1'){ try{ localStorage.setItem('etrainLive','1'); }catch(e){} }
  if((q === '0' || sandbox === '1') && devEnv){ try{ localStorage.setItem('etrainLive','0'); }catch(e){} }
  let local = null;
  try{ local = localStorage.getItem('etrainLive'); }catch(e){}
  if(local === '0' && !devEnv){
    try{ localStorage.removeItem('etrainLive'); }catch(e){}   // 正式域名：清残留自愈
    local = null;
  }
  if(q === '1' || q === '0' || sandbox === '1'){       // URL 显式 -> 直接定（【2026-10-09 P0-1】q='0' 原靠写偏好间接生效，现显式判定）
    LIVE.enabled = (q === '1');
  }else if(window.ETRAIN_LIVE === true || window.ETRAIN_LIVE === false){
    LIVE.enabled = window.ETRAIN_LIVE === true;        // 代码显式指定
  }else if(local === '1' || local === '0'){
    LIVE.enabled = local === '1';                      // 长期偏好（仅开发环境可达此处为 '0'）
  }else{
    LIVE.enabled = true;                               // 注意： 默认：真实后端
  }
})();

/* ---------- A. 会话层 ---------- */
/* 极薄 fetch 封装：与生产 platform-app-cloud.html 的 api() 同形。
   返回后端原始 JSON（不吞错），失败抛 Error 让调用方 try/catch。 */
/* 【2026-10-05 上线前加固】需要 confirm:true 的不可逆动作清单。
   必须与后端 needConfirm 的接入点保持一致（后端加新删除类动作时这里也要加）。 */
const DELETE_ACTIONS = {
  adminUserDelete:1, adminCourseDelete:1, adminChapterDelete:1, adminTaskRevoke:1
};
async function liveApi(action, extra){
  const timing = window.ETRAIN_TIMING;
  const sample = timing ? timing.start(action) : null;
  const body = Object.assign({ action }, extra || {});
  if(timing && action==='data') body.perf=true;
  if(LIVE.token && body.token === undefined) body.token = LIVE.token;
  /* 【2026-10-05 上线前加固】不可逆操作（删用户/删课程/删章节/撤销任务）服务端要求
     confirm:true 才放行。前端侧的真实来源是 confirmBox 二次确认弹窗 —— 用户点「确认删除」
     才会走到这里，所以在这里统一补 confirm:true，等价于"人已确认"。
     注意：不要在这里无条件给所有 action 加：只给这 4 个删除类动作加，
        否则等于把服务端门禁架空（门禁的意义是挡脚本/直调，不挡人）。 */
  if(DELETE_ACTIONS[action] && body.confirm === undefined) body.confirm = true;
  let r, j;
  /* 【2026-10-15 修】请求必须带超时：无 signal 时网络黑洞（代理丢包/连接悬挂）
     会让 fetch 永远 pending —— 登录按钮停在「登录中…」、写操作静默无响应，
     用户只能干等（实况：xhykt.work 上点击登录后 6 秒仍 pending，手动重试又秒通，
     典型间歇性网络故障）。20s 超时后走下方 catch，给用户明确错误。 */
  /* 【2026-10-16 修 · 关键】超时必须覆盖「响应头 + 响应体」**全程**，不能只管到响应头。
     旧写法把 clearTimeout 放在 fetch 的 finally 里 —— 而 fetch 一拿到响应头就 resolve，
     定时器随即被清掉，随后的 `await r.json()`（读响应体）**完全没有超时保护**。
     后果：响应体传输中途挂死（代理丢包 / 连接黑洞 / 弱网下传较大 JSON）时，
     liveApi 永久 pending -> 首屏遮罩「正在加载真实数据…」永不撤、错误卡也永不出现，
     用户只能硬刷新（2026-10-16 用户实测截图：一直转圈）。
     判据与复现：_tools/_p-liveload-hang.js
       S1 响应体挂死 -> 修复前 26s 仍停在遮罩上（红）；修复后出错误卡（绿）
       S2 完全不应答 -> 两版都在 20s 出错误卡（证明既有超时本身有效，只是覆盖不全）
     改法：timer 的生命周期交由**最外层 try/finally** 掌管，覆盖到 body 解析完成；
     abort 会同时中断响应体读取，故 r.json() 阶段同样会抛 AbortError（归一到同一句文案）。
     文案一律保持原样，避免影响既有断言。 */
  const ctrl = (typeof AbortController === 'function') ? new AbortController() : null;
  const timer = ctrl ? setTimeout(function(){ ctrl.abort(); }, 20000) : null;
  const TIMEOUT_MSG = '请求超时（20 秒无响应，请检查网络后重试）';
  try{
    try{
      r = await fetch(LIVE.apiUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: ctrl ? ctrl.signal : undefined
      });
      if(timing) timing.headers(sample);
    }catch(e){
      const msg = (e && e.name === 'AbortError') ? TIMEOUT_MSG : (e.message || e);
      const err = new Error('连不上后端（' + LIVE.apiUrl + '）：' + msg);
      LIVE.lastError = err.message; throw err;
    }
    try{
      j = await r.json();
    }catch(e){
      if(e && e.name === 'AbortError'){
        const err = new Error('连不上后端（' + LIVE.apiUrl + '）：' + TIMEOUT_MSG);
        LIVE.lastError = err.message; throw err;
      }
      throw new Error('后端返回的不是 JSON（HTTP ' + r.status + '）');
    }
  }finally{
    if(timer){ clearTimeout(timer); }
    if(timing) timing.end(sample,!!j && !j.error,j && j.diagnostics);
  }
  if(j && j.error){ const err = new Error(j.error); LIVE.lastError = j.error; throw err; }
  return j;
}

/* 真实登录：写 token + user；随后必须再调 liveRefresh() 拉全量数据 */
async function liveLogin(wid, password){
  const j = await liveApi('login', { wid, password, token: null });
  LIVE.token = j.token; LIVE.user = j.user;
  try{ sessionStorage.setItem('etrainToken', j.token); }catch(e){}
  persistIdentity(j.user);                      // <- 持久化真实身份（跳页后仍能渲染身份牌）
  return j.user;
}

/* 【2026-10-04 · 方案 A 修复】把真实登录身份写进 sessionStorage。
   注意： 为什么必须持久化：MOCKAPI.S 是**内存变量**，页面一跳就回到 mock 默认值（admin/范文淼）。
   而顶栏身份牌由 initTopbar() 渲染，早于 liveRefresh() 的异步完成 ->
   若不落地持久化，**每个学员都会看到「朱子悦」、每个导师都看到「郑丽薪」**（实测线上踩到）。
   键名用 etrainWho（独立于 protoRole，后者只存角色、前者存完整身份）。 */
function persistIdentity(u){
  if(!u || !u.wid) return;
  try{ sessionStorage.setItem('etrainWho', JSON.stringify({ wid:u.wid, role:u.role, name:u.name||u.wid })); }catch(e){}
}
function readIdentity(){
  try{ const s=sessionStorage.getItem('etrainWho'); return s?JSON.parse(s):null; }catch(e){ return null; }
}

/* 用 token 拉全量数据并覆写 MOCK.DB。
   注意： 关键字段映射（见《接线映射表》§1）：
      actionData.levelPhases -> MOCK.DB.phases（改名）；
      actionData.user（单数）-> 会话；
      新后端为管理员合并下发脱敏 users 列表，旧后端才补调 adminUserList。
   注意：【2026-10-04 二次修正】首版以为"漏映射 users"是 bug，补了 map.users —— 实测证明
      **后端确实不下发**（data.users 恒空）。若不补，`admin-users`「用户表」、
      `admin-dashboard`「带教团队」、`student-me`「带教联系人」在 live 模式下会
      永远显示 **mock 种子的假用户**（admin/M1/M2/S001 恰好同名，极易误判为"对的"）。 */
async function liveRefresh(){
  const token = LIVE.token;
  const d = await liveApi('data', {page:livePageName()});
  if(token !== LIVE.token) throw new Error('登录身份已变化，请重新加载页面');
  // 新后端合并管理员列表；旧后端仍走下面的兼容请求。
  const bundledUsers = d.user && d.user.role === 'admin' && Array.isArray(d.users);
  if(bundledUsers){
    MOCK.DB.users = {};
    d.users.forEach(u=>{if(u && u.wid) MOCK.DB.users[u.wid]=u;});
  }
  // 覆盖式写入：只覆盖后端真正下发的键，未下发的保持（如 seedlogCourses）
  const map = {
    courses:'courses', mentors:'mentors', trainees:'trainees',
    gates:'gates', competency:'competency', signoffs:'signoffs', coaching:'coaching',
    learn:'learn', fav:'fav', qa:'qa', rating:'rating', levels:'levels',
    journey:'journey', readiness:'readiness', courseGate:'courseGate',
    settings:'settings', tasks:'tasks', taskDefs:'taskDefs', readinessLines:'readinessLines'
    /* users 单独从数组转换成字典，旧后端由 fetchUsersIfAdmin 补齐。 */
  };
  Object.keys(map).forEach(k=>{ if(d[k] !== undefined) MOCK.DB[map[k]] = d[k]; });
  if(Array.isArray(d.taskDefs)) MOCK.TASK_DEFS.splice(0,MOCK.TASK_DEFS.length,...d.taskDefs);
  if(d.levelPhases) MOCK.DB.phases = d.levelPhases;              // <- 唯一改名点
  /* 【2026-10-15 修】users 镜像补齐：把 trainees / mentors 补成**只增不改**的用户桩。
     为什么必须补（线上实测的完整根因链）：
       后端 actionData **不对非管理员下发 users 字典**（只带自己那一条），
       而前端多个公开助手（todoCounts / visibleTrainees / canReview / pendingList）
       统一是「按 wid 查 userOf(wid).role，再按角色分派」的写法 —— 导师登录后查自己徒弟时
       userOf(徒弟工号) 恒为 undefined -> 抛 TypeError：
         renderHero -> MOCK.todoCounts('S002') -> userOf('S002').role  ← 实测断点
       而该异常发生在 liveRerender 的重绘里，被 liveRerender 的 try/catch 吞掉
       （只 console.warn）-> **页面永久停在数据到达前那一帧**：
       种子数据「朱子悦 / 带教导师郑丽薪」，而顶栏身份牌是真实登录者「史力丹」
       —— 用户报的「身份是史力丹、数据是朱子悦」就是这么来的。
     注意：① **只补缺失键**，绝不覆盖已存在的记录（管理员权威列表优先）；
          ② 管理员采用合并下发的完整列表，旧后端用 adminUserList 替换，
             故「人员管理 / 数据看板」的账号口径不受影响；
          ③ 桩的 role 用 trainees->student / mentors->mentor，与沙盒种子 DB_USERS 的建模一致
             （种子里 S001 这条学员就同时存在于 users 与 trainees）。 */
  try{
    MOCK.DB.users = MOCK.DB.users || {};
    (MOCK.DB.trainees || []).forEach(function(t){
      if(!t || !t.id || MOCK.DB.users[t.id]) return;
      MOCK.DB.users[t.id] = { wid: t.id, role: 'student', name: t.name || t.id,
        dept: t.dept || '', mentorId: t.mentorId || '' };
    });
    (MOCK.DB.mentors || []).forEach(function(m){
      if(!m || !m.id || MOCK.DB.users[m.id]) return;
      MOCK.DB.users[m.id] = { wid: m.id, role: 'mentor', name: m.name || m.id,
        dept: m.dept || '', title: m.title || '' };
    });
  }catch(e){ console.warn('[live] users 镜像补齐失败（不影响其它数据）：' + e.message); }
  /* 会话同步：注意： MOCKAPI / S 由 mock-api.js 定义，正常都在；但**跳页时序**下
     liveBootstrap 可能在页面脚本完成初始化前跑，故一律防御性赋值，
     绝不让「同步会话」这一步抛错把整个 refresh 打断（数据其实已写好）。 */
  /* 注意：非管理员不下发全量 users，管理员优先使用合并列表。
     【2026-10-10 的错误结论，2026-10-15 实测推翻】**别再相信「非管理员页面不消费 DB.users」**：
       这句话只统计了直接 `Object.values(MOCK.DB.users)` 的三处，漏掉了**间接消费**——
       todoCounts / visibleTrainees / canReview / pendingList 这些公开助手全部是
       `userOf(wid).role` 的写法，导师端页面（mentor / mentor-coach / mentor-mentee）
       传进去的正是**徒弟工号**，学员端传的是自己。users 镜像不全 -> 这些助手直接抛异常
       -> 页面渲染中断（且异常被 liveRerender 吞掉，表面看就是「数据没更新」）。
       所以：非管理员也必须把 trainees / mentors 补成桩（见上方「users 镜像补齐」）。 */
  if(d.user){
    LIVE.user = d.user;
    persistIdentity(d.user);                    // <- 持久化（与 liveLogin 同源；覆盖免密恢复路径）
    /* 【2026-10-15 修】身份牌纠正：initRole/initTopbar 早于本异步完成，可能按
       sessionStorage 残留的旧身份渲染（含**已被删除的账号**——身份牌显示一个系统里
       不存在的人，实测线上踩到）。数据到达后按真实身份重渲染一次，顺带把 Mock 会话
       （S.wid/role/name）同步为真实登录者。 */
    try{ if(typeof setRoleSilently==='function') setRoleSilently(d.user.role); }catch(e){}
    const S = (typeof MOCKAPI !== 'undefined' && MOCKAPI && MOCKAPI.S) ? MOCKAPI.S : null;
    if(S){ S.wid = d.user.wid; S.role = d.user.role; S.name = d.user.name; }
    MOCK.DB.users = MOCK.DB.users || {};
    MOCK.DB.users[d.user.wid] = Object.assign({}, MOCK.DB.users[d.user.wid], d.user);
    if(d.user.role === 'admin' && !bundledUsers) await fetchUsersIfAdmin();
  }
  /* 待办角标：refreshTodoDot 在 ui.js（本文件之后加载），跳页时可能尚未定义 -> 防御。 */
  try{
    const dotFn = (typeof UI !== 'undefined' && UI && typeof UI.refreshTodoDot === 'function')
      ? UI.refreshTodoDot : (typeof refreshTodoDot === 'function' ? refreshTodoDot : null);
    const sw = (typeof MOCKAPI !== 'undefined' && MOCKAPI && MOCKAPI.S) ? MOCKAPI.S.wid : null;
    if(dotFn && sw) dotFn(sw);
  }catch(e){ console.warn('[live] 刷新待办角标失败（不影响数据）：' + e.message); }
  return d;
}

/* 旧后端兼容：用 adminUserList 补齐 MOCK.DB.users。
   注意： 必须在「会话已是 admin」后调用；非 admin 会在后端被拒（仅管理员可操作）-> 静默跳过。
   注意：【2026-10-04】不补的话，admin-users「用户表」/ admin-dashboard「带教团队」在 live 模式
      显示的是 mock 种子的假用户（恰好 admin/M1/M2/S001 同名 -> 极易误判为真实数据）。 */
async function fetchUsersIfAdmin(){
  try{
    const r = await liveApi('adminUserList');
    if(r && r.ok && Array.isArray(r.users)){
      const dict = {};
      r.users.forEach(u=>{ if(u && u.wid) dict[u.wid] = u; });
      MOCK.DB.users = dict;
    }
  }catch(e){ /* 非 admin 或无权限：静默（不影响其它数据） */ }
}

/* ---------- B. 写路径：真实 action 包装 ---------- */
/* 每个包装：调真实 action -> 成功后 liveRefresh() -> 触发页面重绘。
   与 mock 版**同签名、同副作用语义**，故页面代码零改动。
   rej 原因仍走 window.__rejNote（后端 reviewTask 的 note 字段）。
   注意：【2026-10-04 修正】mock 层写后走 `rerenderAfterWrite()`（= refreshTodoDot + 调 window.__rerender()）。
      live 层初版**漏了调重绘** -> 写操作虽落库，但页面不重绘，用户看不到变化。
      现统一走 `liveRerender()`：优先 window.__rerender，缺失则回退 window.render()。
      同时**读路径**（liveBootstrap 拉完数据后）也走同一入口 —— 否则首屏停在 mock 那一帧。 */
function applyReadinessResult(out){
  if(!out||!out.ok)return;
  const r=(MOCK.DB.readiness[out.tid]=MOCK.DB.readiness[out.tid]||{});
  if(out.rec)r[out.key]=out.rec;else delete r[out.key];
  if(out.certRevoked){delete r.certifiedAt;delete r.certifiedBy;delete r.certifiedByName;}
}
function liveWrite(action, buildBody, opts){
  opts = opts || {};
  return async function(){
    const args = Array.prototype.slice.call(arguments);
    /* 【2026-10-15 修】写失败必须可见：多数调用点（弹层确认按钮 onclick 直接调
       async 函数）不 catch —— 后端报错/组参失败会变成 **unhandled rejection 静默失败**，
       用户以为操作成功了（实况：添加账号失败 → 用户以为注册成功 → 登录报
       「工号或密码错误」其实是账号根本没建）。统一在这里 toast 后继续抛出
       （有 catch 的调用方会再提示一次，重复但绝不漏报）。 */
    let body, out;
    try{
      body = buildBody.apply(null, args);
      out = await liveApi(action, body);
      if(opts.applyResult) opts.applyResult(out);
    }catch(e){
      try{ toast('操作失败：' + (e && e.message ? e.message : e), 'err'); }catch(_){ }
      throw e;
    }
    if(opts.noRefresh !== true){
      try{ await liveRefresh(); }catch(e){ /* 读失败不阻断写成功提示 */ }
    }
    try{
      if(typeof UI !== 'undefined' && UI.refreshTodoDot && typeof MOCKAPI !== 'undefined' && MOCKAPI && MOCKAPI.S){
        UI.refreshTodoDot(MOCKAPI.S.wid);
      }
      liveRerender();
    }catch(e){ console.warn('[live] 写后重绘失败（数据已落库）：' + e.message); }
    if(opts.closeOnSuccess){
      closeModal();
      toast('已保存登记', 'ok');
    }
    return out;
  };
}

/* ---------- 视频上传接线（2026-10-05） ----------
   [红] 为什么必须分片、且必须浏览器直传 COS（后端注释里记了原因，这里不重复）：
     云函数单请求体上限约 100KB，而 COS 分片要求每片 ≥1MB，两者不可兼容；
     故**分片数据由浏览器直接 PUT 到 COS**，云函数只签 URL 与最终入库。
     为什么不用 AppendObject：那种对象不支持改元数据，Content-Disposition 改不成
     inline（实测 405）-> 浏览器强制下载而非内联播放。

   为什么不用云函数中转单片：一个大视频几百分片，每次多一跳云函数既慢又可能超时。

   注意： 凭证一致性：uploadInit 与 uploadSign 可能落到**不同云函数实例**，
     各自签的 token 快照未必同一份（q-ak 与 token 必须同源，否则 COS 报
     InvalidAccessKeyId）。故每一片都调 uploadSign 拿「该片专属」的 url+token，
     不复用 init 返回的那个 token —— 后端注释里也是这么要求的。 */
const UPLOAD_PART = 5 * 1024 * 1024;
const UPLOAD_PARALLEL = 3;
const UPLOAD_RETRIES = 2; // 首次失败后最多重试两次，仅重试临时网络错误
const UPLOAD_TIMEOUT = 120000;
const activeVideoUploads = new Set();

/* 数据直接 PUT 到 COS；每次尝试使用同一次 uploadSign 返回的 URL + token。 */
async function putPart(url, token, blob){
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), UPLOAD_TIMEOUT);
  try{
    let r;
    try{
      r = await fetch(url, {
        method: 'PUT',
        headers: { 'x-cos-security-token': token },
        body: blob,
        signal: ctrl.signal
      });
    }catch(e){
      const err = new Error(e.name === 'AbortError' ? '分片上传超时' : '分片上传网络中断');
      err.retryable = true;
      throw err;
    }
    if(!r.ok){
      const err = new Error('分片上传失败 HTTP ' + r.status);
      err.retryable = r.status === 408 || r.status === 429 || r.status >= 500;
      throw err;
    }
    const etag = r.headers.get('ETag') || '';
    if(!etag) throw new Error('COS 未返回 ETag，请检查跨域响应头配置');
    return etag;
  }finally{
    clearTimeout(timer);
  }
}

/* 3 路分片直传；回调仍为已完成片数/总片数，兼容现有进度条。 */
async function liveUploadVideo(cid, chid, file, onProgress, options = {}){
  if(!LIVE.enabled) throw new Error('当前是沙盒模式，无法真正上传（沙盒只演示界面）');
  if(!file) throw new Error('没有选文件');
  if(file.size <= 0) throw new Error('文件是空的');
  if(!/\.mp4$/i.test(file.name)) throw new Error('只支持 .mp4（当前项目视频统一 mp4，避免服务端转码开销）');
  const key = JSON.stringify([cid, chid]);
  if(activeVideoUploads.has(key)) throw new Error('该章节正在上传，请等待完成');
  activeVideoUploads.add(key);

  let init = null, done = 0, next = 1, firstError = null, completing = false;
  const practice = cid === '__practice__';
  const winter = cid === '__winter__';
  if((practice || winter) && file.size > 2*1024**3){activeVideoUploads.delete(key);throw new Error('视频不能超过 2GB');}
  const scoped = practice || winter;
  const prefix = winter ? 'winterVideo' : 'practiceVideo';
  const suffixes = {uploadInit:'Init',uploadSign:'Sign',uploadComplete:'Complete',uploadClear:'Abort'};
  const uploadApi = (action,body)=>liveApi(scoped ? prefix+suffixes[action] : action,
    scoped ? Object.assign({},body,{levelId:chid,slot:options.slot==null?0:options.slot,key:init&&init.key,uploadId:init&&init.uploadId,name:file.name,size:file.size}) : body);
  try{
    init = await uploadApi('uploadInit', { cid, chid });
    if(!init || !init.uploadId) throw new Error('上传初始化未返回 uploadId');
    const total = Math.ceil(file.size / UPLOAD_PART);
    const parts = new Array(total);
    async function worker(){
      try{
        while(!firstError && next <= total){
          const pn = next++;
          const blob = file.slice((pn - 1) * UPLOAD_PART, pn * UPLOAD_PART);
          let etag;
          for(let attempt = 0; attempt <= UPLOAD_RETRIES; attempt++){
            if(firstError) return;
            // 重试重新签名，避免使用过期凭据；不混用其他实例的 token。
            const sign = await uploadApi('uploadSign', { cid, chid, uploadId: init.uploadId, partNumber: pn });
            if(firstError) return;
            try{
              etag = await putPart(sign.url, sign.token, blob);
              break;
            }catch(e){
              if(firstError) return;
              if(!e.retryable || attempt === UPLOAD_RETRIES) throw e;
              await new Promise(resolve => setTimeout(resolve, 500 * Math.pow(2, attempt)));
            }
          }
          parts[pn - 1] = { partNumber: pn, etag };
          done++;
          // 进度 UI 异常不能触发重复上传或清理已上传数据。
          if(onProgress){ try{ onProgress(done, total); }catch(e){ console.warn('[upload] 进度更新失败'); } }
        }
      }catch(e){
        if(!firstError) firstError = e;
      }
    }
    // worker 吞入自身错误并停止派发；等所有在途请求结束后才允许清理。
    await Promise.all(Array.from({ length: Math.min(UPLOAD_PARALLEL, total) }, () => worker()));
    if(firstError) throw firstError;
    // parts 按编号写入，与完成顺序无关。所有分片成功后仅合并一次。
    completing = true;
    const fin = await uploadApi('uploadComplete', { cid, chid, uploadId: init.uploadId, parts });
    try{ await liveRefresh(); }catch(e){ /* 读失败不改变上传成功结果 */ }
    try{ liveRerender(); }catch(e){ console.warn('[live] 上传后重绘失败：' + e.message); }
    return fin;
  }catch(e){
    // 合并响应丢失时服务端可能已成功；不要盲目清理已合并的视频。
    if(init && init.uploadId && !completing){
      try{ await uploadApi('uploadClear', { cid, chid }); }catch(_){ /* 保留原始错误 */ }
    }
    if(completing) throw new Error('视频合并结果未确认，请刷新课程核对后再重试：' + e.message);
    throw e;
  }finally{
    activeVideoUploads.delete(key);
  }
}

/* 换 PDF：写课程级 docs。后端 action 已有权限校验与地址格式校验。 */
const liveSetChapterPdf = liveWrite('adminChapterPdf', (cid, name, url) => ({ cid, name, url }));
/* 删章节：后端会连带删 COS 视频对象、但保留学员学习记录。 */
const liveDelChapter = liveWrite('adminChapterDelete', (cid, chid) => ({ cid, chid }));

/* 【2026-10-09 第三轮·模块 B3】作业截图上传（真实链路）：单张 ≤5MB，直接 PUT 到私有对象。
   注意：函数名加 Real 后缀 —— 因为本文件的函数声明会提升到全局并**覆盖** mock-api.js 的同名沙盒实现。
     若直接叫 liveUploadShot，沙盒模式（LIVE.enabled=false）也会拿到这个 live 版本，
     一调用就抛「当前是沙盒模式」→ 沙盒无法演示。故只在 wireLiveWrites 里显式挂 window。 */
async function liveUploadShotReal(levelId, taskId, file){
  if(!LIVE.enabled) throw new Error('当前是沙盒模式，无法真正上传（沙盒只演示界面）');
  if(!file) throw new Error('没有选文件');
  const ALLOW = ['image/jpeg','image/jpg','image/png','image/webp'];
  const ty = String(file.type || '').toLowerCase();
  if(ALLOW.indexOf(ty) < 0) throw new Error('仅支持 JPG / PNG / WebP');
  if(!(file.size > 0)) throw new Error('文件是空的');
  if(file.size > 5*1024*1024) throw new Error('截图超过 5MB 上限：' + file.name);
  const init = await liveApi('uploadInitShot', { levelId, taskId, type: ty, size: file.size, name: file.name });
  if(init && init.error) throw new Error(init.error);
  const put = await fetch(init.url, {
    method: 'PUT',
    headers: init.token ? { 'x-cos-security-token': init.token } : {},
    body: file
  });
  if(!put.ok) throw new Error('截图上传失败 HTTP ' + put.status);
  /* 【上线阻断修复】PUT 完成后必须调 uploadCompleteShot：服务端 HEAD 对象核对
     真实存在性 / 真实大小 / 真实类型，通过后才返回服务端确认过的描述符；
     提交任务时后端只认「已确认」的截图，前端声明的 size/type 不再参与判断。 */
  const fin = await liveApi('uploadCompleteShot', { levelId, taskId, keys: [init.key] });
  if(fin && fin.error) throw new Error(fin.error);
  const got = fin && Array.isArray(fin.shots) && fin.shots[0];
  if(!got) throw new Error('截图完成确认失败，请重新上传');
  return { key: got.key, type: got.type, size: got.size, name: got.name };
}

/* 把当前 window.MOCKAPI 的写函数替换为真实实现（仅当 LIVE.enabled） */
function wireLiveWrites(){
  if(!LIVE.enabled) return false;
  if(!window.MOCKAPI){ console.warn('[live] MOCKAPI 未就绪，跳过接线'); return false; }

  const W = {
    // reviewTask(tid, levelId, taskId, pass) —— 第一参是学员工号
    mockReview: liveWrite('reviewTask', (tid, levelId, taskId, pass)=>({
      tid, levelId, taskId, pass: pass === true,
      note: (typeof window.__rejNote === 'string' && window.__rejNote) || ''
    })),
    // submitTask(tid, levelId, taskId, note, shots) —— tid 由 token 决定，后端忽略
    // 【模块 B1/B5】shots 为「已上传完成的截图描述符」数组，后端强校验归属/类型/大小/张数
    mockSubmitTask: liveWrite('submitTask', (tid, levelId, taskId, note, shots)=>({
      levelId, taskId, note: String(note || ''),
      shots: Array.isArray(shots) ? shots.map(s=>({ key:s.key, type:s.type, size:s.size, name:s.name })) : []
    })),
    mockSetJourney:  liveWrite('adminSetJourney',  (tid, levelId, stage, ok)=>({ tid, levelId, stage, ok })),
    // adminSetReadiness(tid, key, met)：met 1/0/null(清除)。
    // 注意： 后端 adminSetReadiness：met===null 的语义是 data.clear===true（删记录）；
    //    非清除时必须带上当前 value，否则后端会把已登记的数值写成 null（后端 raw==="" -> value=null）。
    mockSetReadiness: liveWrite('adminSetReadiness',(tid,key,met)=>{
      if(met===null)return {tid,key,clear:true};
      const rec=(MOCK.DB.readiness[tid]||{})[key]||{},r=ReadinessRules.evaluate(key,rec.value);
      if(!r.valid)throw new Error(r.error);
      return {tid,key,value:r.value,note:rec.note||''};
    },{noRefresh:true,applyResult:applyReadinessResult}),
    mockSaveReadiness: liveWrite('adminSetReadiness',(tid,key)=>{
      const input=document.getElementById('rdv-'+key),note=document.getElementById('rdn-'+key);
      const r=ReadinessRules.evaluate(key,input&&input.value);
      if(!r.valid)throw new Error(r.error);
      return {tid,key,value:r.value,note:note?note.value.slice(0,200):''};
    },{noRefresh:true,applyResult:applyReadinessResult,closeOnSuccess:true}),
    mockCertify:     liveWrite('adminCertify',     (tid)=>({ tid })),
    mockSetGate:     liveWrite('adminSetSetting',  (on)=>({ key:'enforceGate', value: !!on }),{
      // 用保存响应的真值回填；随后的读取失败不能把已成功的开关画回旧值。
      noRefresh:true,
      applyResult:out=>{
        if(!out || out.ok!==true || !out.settings || typeof out.settings.enforceGate!=='boolean') throw new Error('开关保存结果无效，请刷新核对');
        MOCK.DB.settings=Object.assign({},MOCK.DB.settings,{enforceGate:out.settings.enforceGate});
      }
    }),
    /* 【2026-10-09 P0-2】补传 mentorId/title：表单里选了却从没提交过，
       live 模式新增学员会被后端「学员必须指定导师」拦死（接线遗漏）。 */
    mockAddUser:     liveWrite('adminUserUpsert',  ()=>({
      wid: val('#uWid'), name: val('#uName'), dept: val('#uDept'),
      role: val('#uRole'), password: rawVal('#uPw'),
      mentorId: val('#uMentor'), title: val('#uTitle')
    })),
    mockTransfer:    liveWrite('adminTransferTrainee', (wid)=>({ tid: wid, to: val('#trTo') })),
    mockDeleteUser:  liveWrite('adminUserDelete',  (wid)=>({ wid })),
    mockCourseStatus:liveWrite('adminCourseStatus',(cid, on)=>({ cid, status: on ? 'on' : 'off' })),
    mockDeleteCourse:liveWrite('adminCourseDelete',(cid)=>({ cid })),
    mockCheckin:     liveWrite('checkin',          ()=>({})),
    mockToggleFav:   liveWrite('fav',              (cid)=>({ cid })),
    mockSetRate:     liveWrite('rate',             (cid, n)=>({ cid, n })),
    mockPostQA:      liveWrite('qa',               (cid)=>({ cid, txt: val('#qaTxt') || val('#mpNote') })),
    mockMarkDone:    liveWrite('learn', (cid, chid, type, label, extra)=>{
      extra = extra || {};
      return { cid, chid, done: true, type: type || 'complete', label: label || '',
               speed: extra.speed, resumeAt: extra.resumeAt, dragSkip: extra.dragSkip };
    }),
    mockSubmitSync:  liveWrite('gateMentee', (cid, chid)=>({ cid, chid, note: val('#syncNote') })),
    /* ---------- 【2026-10-09 第三轮·模块 A】 ---------- */
    // 编辑学员资料（姓名/校区/带教老师/计划）—— 复用 adminUserUpsert，不新增 action
    mockEditStudent: liveWrite('adminUserUpsert', (wid, f)=>{
      f = f || {};
      return { wid, name: f.name, dept: f.dept, role: 'student',
               mentorId: f.mentorId };
    }),
    /* 【2026-10-15 · 账号管理并入人员管理】编辑导师资料（姓名/校区/职称）。
       复用 adminUserUpsert（role 固定 mentor）——后端会写 users.json 的 name/dept/title
       并同步 mentors.json 的 name/title；编辑已有导师无需传 password。 */
    mockEditMentor: liveWrite('adminUserUpsert', (wid, f)=>{
      f = f || {};
      return { wid, name: f.name, dept: f.dept, role: 'mentor', title: f.title };
    }),
    // 重置密码：后端 adminResetPw（仅管理员；服务端 scrypt 哈希，不存明文）
    mockResetPw: liveWrite('adminResetPw', (wid, pw)=>({ wid, password: pw })),
    // 换工号（迁移）：后端 adminMigrateWid（dry-run 默认；apply 需 confirm，由 liveApi 决定）
    mockMigrateWid: async function(oldWid, newWid, apply){
      const body = { oldWid, newWid, apply: apply === true };
      if(apply === true) body.confirm = true;      // 用户已在 UI 点过「确认迁移」
      const out = await liveApi('adminMigrateWid', body);
      // dry-run 不写库，不必刷新；apply 成功才刷新 + 重绘
      if(apply === true && out && !out.error){
        try{ await liveRefresh(); }catch(e){}
        try{ liveRerender(); }catch(e){}
      }
      return out;
    },
    /* ---------- 【2026-10-09 第三轮·模块 B】 ---------- */
    // 管理员开关「必传截图」
    mockSetTaskShot: liveWrite('adminSetTaskShot', (taskId, required)=>({ taskId, required: required === true })),
    // 截图读取签名（按身份可见范围，短时 URL）
    mockShotSign: async function(keys){ return await liveApi('shotSign', { keys: Array.isArray(keys)?keys:[] }); }
  };

  // 装机：MOCKAPI 与 window 双份（mock-api.js 两处都导出了）。
  // 注意： 只替换**确实存在**的函数 —— 沙盒目前没有 mockSetComp / mockGateMentor，
  //    若强行新增会让「接口面」与页面认知不符；这两个 action 等页面需要时再接。
  let wired = 0;
  Object.keys(W).forEach(k=>{
    if(typeof window.MOCKAPI[k] === 'function'){
      window.MOCKAPI[k] = W[k];
      window[k] = W[k];
      wired++;
    }
  });
  // 批量通过没有后端 action -> 逐条调真实 reviewTask（保留逐条过权限语义）
  window.MOCKAPI.mockBulkPass = async function(list){
    const items = Array.isArray(list) ? list : [];
    const skip = []; let ok = 0;
    for(const it of items){
      const gate = (typeof canReview === 'function') ? canReview(MOCKAPI.S.wid, it.tid, it.taskId) : true;
      if(gate !== true){ skip.push(Object.assign({}, it, { why: String(gate) })); continue; }
      try{
        await liveApi('reviewTask', { tid: it.tid, levelId: it.lvId || it.levelId, taskId: it.taskId, pass: true, note: '' });
        ok++;
      }catch(e){ skip.push(Object.assign({}, it, { why: e.message || '失败' })); }
    }
    try{ await liveRefresh(); }catch(e){}
    return { ok, skip };
  };
  window.mockBulkPass = window.MOCKAPI.mockBulkPass;

  /* ---------- 两个缺口：按用户 2026-10-04 决策，不接后端 ---------- */
  /* 1. 撤销转正认证：用户选 B（去掉 UI 按钮）。后端确实没有"直接撤销认证"的 action，
     但可用 adminSetReadiness(clear:true) 连带撤销 —— 那会同时删掉该条线登记，语义不同。
     本层不擅自替代；若仍被调用，给出明确说明而不是静默失败。 */
  window.MOCKAPI.mockRevokeCertify = async function(tid){
    if(typeof toast === 'function') toast('该操作暂不支持', 'err');
    return { error: 'unsupported' };
  };
  window.mockRevokeCertify = window.MOCKAPI.mockRevokeCertify;

  /* 2. 达标线阈值可改：用户选 C（去掉该功能）。后端阈值为常量、无写接口。
     若旧入口仍被触发，明确拒绝，不做"假生效"。 */
  window.MOCKAPI.mockSetReadinessThreshold = async function(){
    if(typeof toast === 'function') toast('阈值暂不支持在线修改', 'err');
    return { error: 'unsupported' };
  };
  window.mockSetReadinessThreshold = window.MOCKAPI.mockSetReadinessThreshold;

  console.log('[live] 已接线真实后端：' + LIVE.apiUrl + '（写路径 ' + wired + ' 个 + 批量通过）');
  window.liveUploadShot = liveUploadShotReal;   // 仅真实模式覆盖；沙盒模式保留 mock-api.js 的沙盒实现
  return true;
}

/* 小工具：读表单值（找不到则返回空串，避免 undefined 传到后端） */
function rawVal(sel){ const e = document.querySelector(sel); return e ? String(e.value || '') : ''; }
function val(sel){ return rawVal(sel).trim(); }

/* ---------- 统一重绘入口（live 层的兜底，不依赖页面注册 __rerender） ----------
   注意：【2026-10-04 修正 · 关键】
     真实数据是**异步**到达的，而页面普遍在 `DOMContentLoaded` 里**同步**调 render() 渲一帧
     （此时 DB 还是 mock 种子、S.wid 还是默认 'admin'）-> 首屏是假数据。
     mock 层的写路径靠 `window.__rerender()` 覆盖重绘，但**只有部分页面注册了它**：
       实测 student-level.html / student-me.html **没有** window.__rerender（只有内部 render）。
     若只调 __rerender，这两个页面会**永远停在 mock 那一帧**（实测：显示 admin 的假进度
     「已看 3/3 · 1.25× 倍速」，而真实临时号 learn 记录为空）。
   回退策略：__rerender 存在用它；否则**直接调页面自己的 window.render()**。
     实测 12 个页面**全都有** window.render（函数声明绑定到全局），故此回退覆盖面 100%，
     且**无需改任何页面代码**（守住"接线不改页面"的原则）。 */
function liveRerender(){
  let rendered=true;
  try{
    if(typeof window.__rerender === 'function'){ window.__rerender(); }
    else if(typeof window.render === 'function'){ window.render(); }
    else{ rendered=false;console.warn('[live] 页面未暴露 render/__rerender，无法重绘（数据已就绪）'); }
  }catch(e){
    rendered=false;
    console.warn('[live] 重绘失败（数据已就绪，仅 UI 未刷新）：' + e.message);
  }
  /* 【2026-10-18 修】顶栏只在页面 DOMContentLoaded 里渲一次（各页 `slot.innerHTML = topbarHTML()`），
     而真实 settings 要等本函数之前的 liveRefresh 才到 —— 于是「强制解锁」开关的
     checkbox/标签**永远停在种子默认值 false**。
     线上实测（2026-10-18）：服务端 settings.enforceGate = true（data 接口原始响应确认），
     顶栏却显示「强制解锁 已关」，管理员以为没开，其实学员一直在被强顺序闯关卡着。
     重绘正文之后必须把开关按**服务端真值**再画一次。 */
  try{
    if(typeof UI!=='undefined' && typeof UI.syncGateSwitchUI==='function'
       && window.MOCK && MOCK.DB && MOCK.DB.settings){
      UI.syncGateSwitchUI(MOCK.DB.settings.enforceGate===true);
    }
  }catch(e){ /* 公开页/无顶栏页无此开关 -> 忽略 */ }
  return rendered;
}

/* ---------- P0-2（2026-10-05）：首屏加载态 / 失败错误条 / token 失效收敛 ----------
   [红] 为什么必须加这一层（实测三连，见《上线前优化清单》P0-2）：
     1. 联网时：DOMContentLoaded 里页面已同步用 mock 种子渲了一帧「走完 3 关」的假进度，
        真实数据要 600ms~1.4s 才到 -> 用户每次跳页都看到一次假数据；
     2. 断网/后端故障：永远停在假进度，且实测 toast 不出现 -> 用户拿着假数据操作；
     3. token 失效：页面照常渲染，既不提示也不跳登录 -> 以为登录有效，写操作其实全失败。
   修法：
     1. 有 token 就**在发起请求前**同步压上加载态（main 用 visibility 隐藏，保留高度防跳动）；
     2. 失败**不放出来**，改显示居中错误卡 + 重试按钮；
     3. 后端明确说「登录已失效」-> 清登录痕迹 + 走 requireLogin()（接上 5g 未登录收敛）。
   注意： 时序：liveBootstrap 的同步部分跑在页面的 DOMContentLoaded 处理器之后、
        浏览器首次绘制之前 -> 假数据那一帧**根本不会被画出来**。 */
function livePageName(){
  var f = (location.pathname.split('/').pop() || '').split('?')[0];
  return f;
}
/* login.html 刻意豁免：它是给「还没登录」的人看的，
   已登录用户访问时若被加载层盖住，反而正常不了。 */
function liveGateAllowed(){
  return !/^login\.html$/.test(livePageName());
}
function liveSetLoading(on){
  var h = document.documentElement;
  try{
    if(on) h.setAttribute('data-live-loading','1');
    else h.removeAttribute('data-live-loading');
  }catch(e){}
  var n = document.getElementById('__liveLoad');
  if(on){
    if(!n && document.body){
      n = document.createElement('div'); n.id = '__liveLoad'; n.className = 'liveload';
      n.setAttribute('role','status');
      n.setAttribute('aria-live','polite');
      n.innerHTML = '<div class="liveload-box">'+
        '<div class="liveload-dots" aria-hidden="true"><i></i><i></i><i></i></div>'+
        '<b>正在准备你的学习空间</b>'+
        '<div class="liveload-divider" aria-hidden="true"></div>'+
        '<div class="liveload-tips" aria-hidden="true">'+
        '<span class="liveload-tip"><em>学习小贴士</em>每天进步一点，离通关更近一步。</span>'+
        '<span class="liveload-tip"><em>学习小贴士</em>学完记得练一练，让知识变成能力。</span>'+
        '<span class="liveload-tip"><em>学习小贴士</em>遇到难题，别忘了向带教老师求助。</span></div></div>';
      document.body.appendChild(n);
    }
  }else if(n){ n.remove(); }
}
function liveClearError(){
  var n = document.getElementById('__liveErr');
  if(n) n.remove();
}
function liveShowError(msg, noRetry){
  /* [红] 只移除动画层、**保留** data-live-loading —— 错误时主内容区必须继续隐藏，
     否则断网用户看到的还是本地示例数据（实测 B3 失败就是这个原因：
     最初版本在这里调 liveSetLoading(false)，把隐藏标记也一并撤了）。
     真正放出来只有两条路：重试成功（liveBootstrap）或 token 失效（liveOnAuthExpired）。 */
  var ln = document.getElementById('__liveLoad');
  if(ln) ln.remove();
  try{ document.documentElement.setAttribute('data-live-loading','1'); }catch(e){}
  var n = document.getElementById('__liveErr');
  if(!n && document.body){
    n = document.createElement('div'); n.id = '__liveErr'; n.className = 'liveerr';
    document.body.appendChild(n);
  }
  if(!n) return;
  /* 注意： 不能用全局 esc（ui.js 才有，design-spec 之类页面会 undefined）—— 与 requireLogin 同一教训 */
  var safe = String(msg == null ? '' : msg).replace(/[<>&]/g, '');
  n.innerHTML = '<div class="liveerr-box">'+
    '<b>数据加载失败</b>'+
    '<span class="liveerr-msg">'+safe+'</span>'+
    (noRetry ? '' : '<button class="btn" type="button" id="__liveRetry">重试</button>')+
    '<span class="liveload-sub">页面暂不显示数据，以免你看到的是本地示例数据。</span>'+
  '</div>';
  var b = document.getElementById('__liveRetry');
  if(b) b.addEventListener('click', function(){ liveShowError('正在重试…', true); liveBootstrap(); });
}
/* 后端说 token 无效：清干净登录痕迹，再交回给 5g 的未登录收敛 */
function liveOnAuthExpired(){
  liveSetLoading(false);                    /* [红] 必须先放出来，否则 requireLogin 写进 main 的占位也被隐藏 */
  liveClearError();
  try{
    sessionStorage.removeItem('etrainToken');
    sessionStorage.removeItem('etrainWho');
    sessionStorage.removeItem('protoRole');
    sessionStorage.removeItem('etrainPreWid');
  }catch(e){}
  LIVE.token = null; LIVE.user = null;
  if(typeof requireLogin === 'function'){ requireLogin(livePageName()); return; }
  liveShowError('登录已失效，请重新登录。', true);
}
/* 后端「登录已失效」的判据：只认这一句，别用宽泛的 /token/（会把别的错误误判成掉登录） */
function isAuthError(e){
  var m = String((e && e.message) || e || '');
  return m.indexOf('登录已失效') >= 0;
}

/* ---------- 一次性握手：进入任一页面时若开了 live 就登录+拉数 ----------
   注意： 不做自动跳转、不自动登录（避免无密码时卡死）。
   登录由 login.html 显式调用 LIVE.login()；其余页面只做「有 token 就 refresh」。 */
async function liveBootstrap(){
  if(!LIVE.enabled) return;
  // 复用上次 token（同标签页会话内）
  try{ if(!LIVE.token) LIVE.token = sessionStorage.getItem('etrainToken') || null; }catch(e){}
  if(!LIVE.token){ console.info('[live] 未登录：请从登录页用工号+密码进入'); return; }
  if(liveGateAllowed()) liveSetLoading(true);
  try{
    await liveRefresh();
    liveSetLoading(false);
    liveClearError();
    const rendered=liveRerender();
    if(window.ETRAIN_TIMING) window.ETRAIN_TIMING.ready(rendered);
    return true;
  }catch(e){
    console.warn('[live] 拉取真实数据失败：' + e.message);
    if(isAuthError(e)){ liveOnAuthExpired(); return false; }
    if(liveGateAllowed()) liveShowError(e.message);
    else if(typeof toast === 'function') toast('真实后端拉取失败：' + e.message, 'err');
    return false;
  }
}

/* ---------- 导出 ---------- */
window.LIVE = LIVE;
window.liveApi = liveApi;
window.LIVE.login = liveLogin;
window.LIVE.refresh = liveRefresh;
window.LIVE.wire = wireLiveWrites;
window.LIVE.bootstrap = liveBootstrap;

// After a long pause a range request may need a new temporary URL.
// Only reuse a matching video still visible to this account in a new snapshot.
document.addEventListener('error', async event => {
  const player = event.target;
  if (!(player instanceof HTMLVideoElement) || !LIVE.enabled || !LIVE.token || !player.src) return;
  const src = player.src;
  const old = new URL(src);
  if (!old.searchParams.has('q-signature') || Date.now()-Number(player.dataset.linkRetry||0)<30000) return;
  player.dataset.linkRetry = String(Date.now());
  const time = player.currentTime;
  const token = LIVE.token;
  try {
    const data = await liveApi('data', {page:livePageName()});
    if (LIVE.token !== token || !player.isConnected || player.src !== src) return;
    const urls = (data.courses || []).flatMap(c => (c.chapters || []).map(ch => ch.src));
    const clips = Object.values(data.settings?.practiceVideos || {}).flat();
    urls.push(...clips.map(clip => clip?.url));
    const fresh = urls.find(url => typeof url === 'string' && url !== src &&
      url.startsWith(old.origin+old.pathname+'?') && url.includes('q-signature='));
    if (fresh) {
      player.src = fresh;
      if (time > 0) { player.currentTime = time; player.play().catch(()=>{}); }
      return;
    }
  } catch(error) {
    if (isAuthError(error)) { liveOnAuthExpired(); return; }
  }
  if (typeof toast === 'function') toast('视频暂时无法加载，请刷新重试。','err');
}, true);
/* 上传相关（2026-10-05）。挂 window 而非 LIVE：它们需要页面拿 file 对象和
   进度回调自己编排，不是「写完自动刷新」的那类小操作。
   注意： 教训（任务 G 踩过）：全局函数并非处处可用 —— `esc` 在 ui.js，
     design-spec.html 不引 ui.js 就报 undefined。故这三个函数**只依赖
     liveApi / LIVE**，不碰 UI / toast，调用方（页面）自己负责提示与弹层。 */
window.liveUploadVideo = liveUploadVideo;
window.liveSetChapterPdf = liveSetChapterPdf;
window.liveDelChapter = liveDelChapter;

/* ---------- 自启动（页面无需改一行 JS，只需多引一个 <script>） ----------
   时机：本文件在 mock-api.js 之后加载；但页面自己的 DOMContentLoaded 处理器
   （可能触发首次 render）会先跑。故这里在 DOMContentLoaded 里只做两件不抢时序的事：
     1. wire()  —— 换掉写函数（纯赋值，立即生效，不影响首屏）
     2. bootstrap() —— 异步拉真实数据；拉到后走 liveRerender() 覆盖首屏
        （优先 __rerender，缺失回退页面自己的 render()——见 liveRerender 注释）
   若页面在拉到数据前已用 mock 种子渲染过一帧，会在 liveRefresh 后自动重绘覆盖，
   不会留下"看起来是假数据"的中间态（真数据到达即覆盖）。 */
document.addEventListener('DOMContentLoaded', function(){
  if(!LIVE.enabled) return;
  if(livePageName()==='login.html') {
    // The login page only needs the current identity, no course or demo data.
    try { LIVE.token=sessionStorage.getItem('etrainToken') || null; } catch {}
    return;
  }
  try{ wireLiveWrites(); }catch(e){ console.warn('[live] wire 失败', e); }
  liveBootstrap();
});
