// 第二集可玩版：在 game.html?play 里加载。引擎每帧照常 drawFrame(t)，这里负责
//   1. 音乐 / 台词 / 过场音效按时间排进 WebAudio，用音频时钟当游戏时钟
//   2. 键盘 / 触屏输入 → 实时判定，写进每个音符的 result / jt（引擎据此算分、画打击和失误）
//   3. 过场：<video> 盖在画布上，按时钟同步
//   4. 玩家打漏时，搭档随机吐槽一句（用现成的台词音频）
// 操作：F / D / ↑ = 上（空中轨），J / K / ↓ = 下（地面轨）；触屏点上半屏 / 下半屏。连打时随便按。
(async () => {
  const BASE = '../';
  const Q = new URLSearchParams(location.search);
  const OFFSET = (+Q.get('offset') || 0) / 1000;          // 手动校准：?offset=毫秒（正数 = 判定往后挪）
  let PERFECT = 0.06, GREAT = 0.12, WINDOW = 0.16;   // 12-15 放宽一点（原 0.05 / 0.10 / 0.13）

  // ---------- 先把画布铺满窗口（16:9，加载界面也要缩放），视频叠在同一位置 ----------
  const stage = document.createElement('div'); stage.style.cssText = 'position:fixed;left:0;top:0';
  cv.parentNode.insertBefore(stage, cv); stage.appendChild(cv);
  cv.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%';
  const fit = () => { const s = Math.min(innerWidth / W, innerHeight / H), w = W * s, h = H * s;
    Object.assign(stage.style, { width: w + 'px', height: h + 'px', left: (innerWidth - w) / 2 + 'px', top: (innerHeight - h) / 2 + 'px' }); };
  addEventListener('resize', fit); fit();

  // ---------- 加载界面：只等背景 / 精灵（几 MB）就进标题，其余在标题和选人时后台下载 ----------
  let loadMsg = '加载中…', preFrac = null, preTxt = '';
  const drawLoading = () => { g.setTransform(1, 0, 0, 1, 0, 0); g.fillStyle = '#120a35'; g.fillRect(0, 0, W, H);
    text(loadMsg, W / 2, H / 2, 64, '#fff', '#3a0636', 8);
    const L = window.__load, f = preFrac ?? (L.total ? L.done / L.total : 0) * 0.04;
    g.fillStyle = '#3a1670'; g.fillRect(560, 600, 800, 24);
    g.fillStyle = '#ff5fc8'; g.fillRect(560, 600, 800 * f, 24);
    if (preTxt) text(preTxt, W / 2, 690, 36, '#cfc6ff', '#3a0636', 5);
    text('第一次打开要下载全部资源（约 50 MB），之后从缓存读取，很快', W / 2, 780, 30, '#8f86c8', '#120a35', 4); };
  let readyDone = false;
  const prog = () => { if (readyDone) return; drawLoading(); requestAnimationFrame(prog); };
  prog();
  // 网页版有资源清单：进标题前把全部资源（音乐、台词、过场视频、动画图集、谱面）一次下进内存，之后都从内存取
  const PRE = new Map();
  const abs = u => new URL(u, location.href).href;
  const V = u => (window.__Vu ? window.__Vu(u) : u);   // 网页版加版本号（?v=内容哈希），配合一年的缓存
  window.__pre = u => PRE.get(abs(u)) ?? V(u);
  const preload = (async () => {
    let man; try { const r = await fetch('manifest.json'); if (!r.ok) return; man = await r.json(); } catch (e) { return; }
    const tot = man.reduce((a, x) => a + x[1], 0); let got = 0;
    const upd = () => { preFrac = 0.04 + 0.96 * got / tot; preTxt = `${(got / 1e6).toFixed(1)} / ${(tot / 1e6).toFixed(0)} MB`; };
    const one = async ([path, size]) => {
      const url = abs('../' + path); let n = 0;
      for (let tries = 0; tries < 3; tries++) {
        try {
          const r = await fetch(V(url)); if (!r.ok) throw 0;
          const rd = r.body.getReader(), parts = [];
          for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); n += value.length; got += value.length; upd(); }
          const blob = new Blob(parts, { type: r.headers.get('content-type') || '' });
          PRE.set(url, /\.(mp3|wav)$/.test(path) ? await blob.arrayBuffer() : URL.createObjectURL(blob));
          got += size - n; upd(); return;
        } catch (e) { got -= n; n = 0; }
      }
      got += size; upd();   // 三次都失败：跳过，之后按原路径再取
    };
    const q = man.slice(); upd();
    await Promise.all([...Array(6)].map(async () => { while (q.length) await one(q.shift()); }));
  })();
  await Promise.all([window.ready, preload]);
  readyDone = true;

  // ---------- 谱面：清掉剧本里的判定结果，改由玩家决定 ----------
  const JUDGED = n => n.kind === 'tap' || n.kind === 'hold' || (n.kind === 'dodge' && n.parry);
  const AUTO = n => n.kind === 'pick' || n.kind === 'heart' || (n.kind === 'dodge' && !n.parry);   // 地刺要玩家按“上”跳过
  const whoOf = (n, lane) => n.who === 'both' ? (lane === 'air' ? 'tang' : 'chen') : n.who;

  // ---------- 音频 ----------
  const AC = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' });
  const master = AC.createGain(); master.connect(AC.destination);
  const bus = gain => { const n = AC.createGain(); n.gain.value = gain; n.connect(master); return n; };
  const MUS = bus(0.75), SFXB = bus(0.6), VOX = bus(1.1), SWING = bus(0.25);
  // 音量设置（存在本机）：BGM / 打击音效 / 台词，各 0–150%；BGM 再乘每首歌的响度校正（谱面里的 gain）
  let VOL = { bgm: 1, sfx: 1, vox: 1, dim: 0.3, speed: 0.9 };
  try { Object.assign(VOL, JSON.parse(localStorage.getItem('ep2_vol')) || {}); } catch (e) {}
  function applyVol() {
    MUS.gain.value = 0.75 * VOL.bgm * ((typeof C !== 'undefined' && C && C.gain) || 1);
    SFXB.gain.value = 0.6 * VOL.sfx; SWING.gain.value = 0.25 * VOL.sfx; VOX.gain.value = 1.1 * VOL.vox; window.__bgDim = VOL.dim;
    SPEED = 1000 * VOL.speed * (window.__dspeed || 1);   // 12-17：简单 / 普通再降速，非音游玩家看得过来   // 音符速度：0.5–1.6 倍，1.0 = 1000 px/s
    localStorage.setItem('ep2_vol', JSON.stringify(VOL));
  }
  applyVol();
  // 网页版把台词 / 过场音频转成 mp3（window.AUDIO_MP3）；打击音效保留 wav（mp3 开头有几十毫秒空白）
  const aurl = url => window.AUDIO_MP3 && !url.includes('/sfx/') ? url.replace(/\.wav$/, '.mp3') : url;
  const getBuf = async url => { const ab = PRE.get(abs(aurl(url)));   // 预下载过的直接解码（复制一份，decode 会把原件转移走）
    return AC.decodeAudioData(ab ? ab.slice(0) : await (await fetch(V(aurl(url)))).arrayBuffer()); };
  let loaded = 0, total = 0;
  const track = p => { total++; return p.then(x => { loaded++; return x; }); };
  const SFX_NAMES = ['hit_chen_air', 'hit_chen_ground', 'hit_tang_air', 'hit_tang_ground', 'miss', 'pick', 'heart', 'whoosh'];
  const TEASE_FILES = ['chen_ouch', 'tang_slow', 'tang_wa', 'chen_blown', 'tang_jam', 'chen_jam', 'chen_soaked', 'chen_sit', 'tang_again', 'chen_again'];
  const cfg0 = await (await fetch(V(BASE + 'video/cutscene/cuts.json'))).json().catch(() => ({}));
  let music = null, SFX = {}, TEASE = {}, csAud = [null, null, null], ASSETS_OK = false;
  // 公共资源（和选哪首歌无关）：打击音效、吐槽台词、过场音频、开局动画（base / select），进标题就开始在后台下
  const imgL0 = window.__load.done, imgT0 = window.__load.total;
  const common = Promise.all([
    Promise.all(SFX_NAMES.map(k => track(getBuf(BASE + 'audio/sfx/' + k + '.wav')))),
    Promise.all(TEASE_FILES.map(k => track(getBuf(BASE + 'audio/voice_lines/' + k + '.wav')).catch(() => null))),
    Promise.all(['cs1_pre', 'cs1', 'cs2', 'cs1_pre_t', 'cs1_t'].map(k => track(getBuf(BASE + 'video/cutscene/' + k + '.wav')).catch(() => null))),
    window.loadAnims(window.ANIMS_ALL.filter(k => window.ANIM_GROUP(k) === 'select')).then(() =>
      window.loadAnims(window.ANIMS_ALL.filter(k => window.ANIM_GROUP(k) === 'base'))),
  ]).then(([sfxArr, teaseArr, cs]) => {
    csAud = cs;
    SFX = Object.fromEntries(SFX_NAMES.map((k, i) => [k, sfxArr[i]]));
    TEASE = Object.fromEntries(TEASE_FILES.map((k, i) => [k, teaseArr[i]]));
  });
  // 选曲：3 首 × 简单 / 普通。选定后换谱面（全局 C），再下这首歌的音乐和台词
  const SONGS = [
    { id: 'gummy', title: 'Gummy Drive', bpm: 170, len: '2:27', tag: '剧情原版', lv: [3, 6, 10], bg: 'wuling_street', who: ['chen'], file: 'cands/future-bass-gummy-drive-355395.mp3', gain: 0.822, pv: 37.51, bar: 1.4118 },
    { id: 'dnb_speed', title: 'Drum and Bass Speed', bpm: 150, len: '2:34', tag: '新曲', lv: [3, 6, 9], bg: 'wuling_city', who: ['tang'], file: 'cands/drum-n-bass-drum-and-bass-speed-151761.mp3', gain: 0.61, pv: 39.657, bar: 1.6 },
    { id: 'jp_boss', title: 'Japanese Boss Battle', bpm: 134, len: '2:54', tag: '新曲', lv: [2, 5, 9], bg: 'qingbo_night', who: ['chen', 'tang'], file: 'cands/video-games-japanese-gaming-boss-battle-music-624650.mp3', gain: 0.785, pv: 43.62, bar: 1.791 },
  ];
  const DSPEED = [0.7, 0.85, 1.0];                                  // 各难度的音符速度倍率（再乘设置里的“音符速度”）
  const DWIN = [[0.075, 0.14, 0.19], [0.065, 0.13, 0.17], [0.06, 0.12, 0.16]];   // 判定窗：完美 / 良好 / 能打到
  const DIFFS = [{ id: 'easy', name: '简单', col: '#3dd68c', desc: '慢速、只在拍点上出怪，开局有教程' },
                 { id: 'normal', name: '普通', col: '#ff8a3d', desc: '有八分音符和双押，开局有教程' },
                 { id: 'hard', name: '困难', col: '#ff3f6c', desc: '成片原版谱面：十六分、长按时另一轨也要打' }];
  let songIdx = Math.max(0, SONGS.findIndex(x => x.id === (Q.get('song') || localStorage.getItem('ep2_song'))));
  let diffIdx = Math.max(0, DIFFS.findIndex(x => x.id === (Q.get('diff') || localStorage.getItem('ep2_diff') || 'easy')));
  let MILE = [];
  // ---------- 出场顺序（选人画面按 Enter 时显示的角色先上） ----------
  // 汤汤先上：剧本台词按原时间换成对调后的版本；连击台词由当时的“灵体”搭档来喊
  const SWAPV = {   // 原台词文件 → 汤汤先上时换成谁说什么
    tang_dontlose: ['chen', 'chen_t_dontfall', '大当家，可别一上来就摔跤哦！'],
    chen_watch: ['tang', 'tang_here', '姑奶奶来了！看我的！'],
    chen_mine: ['tang', 'tang_t_mine', '这家伙交给我！'],
    chen_fever: ['tang', 'tang_t_fever', '来劲咯！姑奶奶要认真了！'],
    tang_ko: ['chen', 'chen_t_ko', '漂亮！这下我给满分！'],
    tang_here: ['chen', 'chen_mine', '这家伙交给我！'],
    chen_c250: ['tang', 'tang_dontlose', '小青龙，别给我丢人啊！'],
    tang_sure: ['chen', 'chen_watch', '看好了你！'],
    tang_dragon: ['chen', 'chen_t_dragon', '这么大一只……正好让我练练剑！'],
    chen_charge: ['tang', 'tang_t_charge', '这才像话！冲啊小青龙！'],
  };
  const MILE_DEF = {   // 喊连击的人 → [文件, 台词]；100 连后被夸的人回一句
    tang: { 50: ['tang_c50', '哟，五十连，还凑合吧。'], 100: ['tang_c100', '一百连？行啊你，没白跟姑奶奶混！'], 150: ['tang_c150', '一百五！算你厉害，行了吧。'], 200: ['tang_c200', '两百连！小青龙今天吃错药啦？'], reply: ['chen', 'chen_nottyours', '谁跟你混了！'] },
    chen: { 50: ['chen_t50', '哟，五十连，大当家还挺稳嘛。'], 100: ['chen_t100', '一百连！大当家今天状态不错嘛～'], 150: ['chen_t150', '一百五！行吧行吧，算你厉害。'], 200: ['chen_t200', '两百连？大当家今天偷吃蜜饼了吧？'], reply: ['tang', 'tang_t_sure', '那是！'] },
  };
  const VBUF = {};   // 台词文件名 → AudioBuffer
  const vline = f => VBUF[f] || null;
  const SWAP = w => w === 'chen' ? 'tang' : w === 'tang' ? 'chen' : w;
  let ORIG = null, FIRST = 'chen';
  // 汤汤先上要的素材（新过场 + 新台词）都在才开放；否则照原顺序
  const orderReady = () => !!(csAud[3] && csAud[4]) && Object.values(SWAPV).map(r => r[1]).concat([50, 100, 150, 200].map(N => MILE_DEF.chen[N][0]), MILE_DEF.chen.reply[1]).every(f => VBUF[f]);
  function applyOrder(first) {
    if (!ORIG) return; if (first === 'tang' && !orderReady()) first = 'chen';
    FIRST = first; const sw = first === 'tang';
    C.notes.forEach((n, i) => { n.who = sw ? SWAP(ORIG.who[i]) : ORIG.who[i]; });
    C.scenes.forEach((sc, i) => { const o = ORIG.scenes[i]; if (o.runner) { sc.runner = sw ? SWAP(o.runner) : o.runner; sc.spirit = sw ? SWAP(o.spirit) : o.spirit; } });
    C.voice = ORIG.voice.map(v => {
      const k = v.file.split('/').pop().replace(/\.(wav|mp3)$/, ''), r = sw && SWAPV[k];
      if (!r) return { ...v };
      const b = vline(r[1]); return { ...v, who: r[0], file: 'audio/voice_lines/' + r[1] + '.wav', text: r[2], buf: b, dur: b ? b.duration + 0.1 : v.dur };
    });
    buildSegs(C.cuts || cfg0); for (const sg of SEGS) sg.aud = csAud[sg.audK];
  }
  window.__order = () => FIRST;
  const mileFired = new Set();
  const busy = (at, dur, skip) => C.voice.some(o => o !== skip && at < o.t + (o.dur || 2) + 0.15 && o.t < at + dur + 0.15);
  function sayNow(v, at) { const c = { ...v, t: at, player: true }; C.voice.push(c); play(v.buf, T0 + at, VOX); return c; }
  window.__mile = () => ({ fired: [...mileFired] });   // 调试用
  const milePend = new Map();   // N → 达到连击的时刻；等到没人说话的空档再喊
  function comboVoices(t, combo) {
    for (const N of [50, 100, 150, 200]) {
      if (mileFired.has(N)) continue;
      if (combo < N) { milePend.delete(N); continue; }          // 等空档时断连了：这句作废，下次连到再说
      if (!milePend.has(N)) milePend.set(N, t);
      const sp = (sceneAt(t).spirit) || 'tang', D = MILE_DEF[sp], b = vline(D[N][0]);
      const v = b && { t: 0, who: sp, text: D[N][1], buf: b, dur: b.duration + 0.1, file: D[N][0] };
      if (!v || t - milePend.get(N) > 8) { mileFired.add(N); continue; }
      const at = t + 0.15; if (busy(at, v.dur || 2)) continue;
      mileFired.add(N); const c = sayNow(v, at);
      if (N === 100) { const [rw, rf, rs] = D.reply, rb = vline(rf), at2 = c.t + v.dur + 0.6;
        if (rb && !busy(at2, rb.duration, null)) sayNow({ t: 0, who: rw, text: rs, buf: rb, dur: rb.duration + 0.1 }, at2); }
    }
  }
  let SEL_T1 = 0, SEL_V = {}, SEGS = [], assets = null, songMusic = null;
  // 解码过的歌只留一首（整首解码约 60 MB），选曲试听和正式开打共用
  let songCache = { file: null, buf: null };
  const songBuf = async file => { if (songCache.file === file) return songCache.buf;
    const buf = await getBuf(BASE + 'audio/' + file); songCache = { file, buf }; return buf; };
  // 选曲画面：放当前选中那首的副歌（FEVER 段，循环 8 小节），切歌时淡出淡入；带到选人画面继续放
  let pvIdx = -1, pvTimer = null, pvBeat = null;
  function stopPreview(fade = 0.3) {
    if (!preview) return; const p = preview; preview = null;
    p.g.gain.cancelScheduledValues(AC.currentTime); p.g.gain.setTargetAtTime(0, AC.currentTime, fade / 3);
    try { p.stop(AC.currentTime + fade + 0.05); } catch (e) {}
  }
  window.__pvState = () => preview && { file: songCache.file, loopStart: preview.loopStart, gain: preview.g.gain.value, phase };   // 调试用
  function songPreview() {
    if (pvIdx === songIdx) return;
    const i = pvIdx = songIdx; clearTimeout(pvTimer); stopPreview();
    pvTimer = setTimeout(async () => {
      const S = SONGS[i], buf = await songBuf(S.file).catch(() => null);
      if (!buf || pvIdx !== i || !['songs', 'settings'].includes(phase)) return;
      stopPreview(0.1);
      const src = AC.createBufferSource(); src.buffer = buf; src.loop = true;
      src.loopStart = S.pv; src.loopEnd = Math.min(buf.duration, S.pv + 8 * S.bar);
      const pg = AC.createGain(); pg.gain.setValueAtTime(0, AC.currentTime);
      pg.gain.linearRampToValueAtTime(0.6 * S.gain / ((C && C.gain) || 1), AC.currentTime + 0.8);   // MUS 总线带着上一张谱面的响度校正，这里换算回来
      src.connect(pg); pg.connect(MUS); src.start(AC.currentTime, S.pv); src.g = pg; preview = src; pvBeat = { t0: AC.currentTime, bpm: S.bpm, i };
    }, 250);
  }
  async function prepareSong() {
    const S = SONGS[songIdx], D = DIFFS[diffIdx]; ASSETS_OK = false;
    localStorage.setItem('ep2_song', S.id); localStorage.setItem('ep2_diff', D.id);
    C = await (await fetch(`charts/${S.id}_${D.id}.json`)).json();
    C.title = S.title; C.level = S.lv[diffIdx]; C.diffName = D.name; [PERFECT, GREAT, WINDOW] = DWIN[diffIdx]; window.__dspeed = DSPEED[diffIdx]; applyVol();
    TUT = { seen: {} };
    for (const n of C.notes) { delete n.result; delete n.miss; delete n.jt; n.presses = 0; }
    C.notes.forEach((n, i) => n.i = i);
    C.voice = C.voice.filter(v => !v.miss);
    SEL_T1 = C.scenes[0].t1; SEL_V = {};
    for (const v of C.voice) if (v.t < SEL_T1) SEL_V[v.who] = v;
    C.voice = C.voice.filter(v => v.t >= SEL_T1);
    // 连击台词（汤汤报 50 / 100 / 150 / 200 连、陈千语回嘴）：剧本里是固定时间，可玩版改成真的连到才喊
    MILE = C.voice.filter(v => /(tang_c(50|100|150|200)|chen_nottyours)\.wav$/.test(v.file));
    C.voice = C.voice.filter(v => !MILE.includes(v));
    ORIG = { who: C.notes.map(n => n.who), scenes: C.scenes.map(sc => ({ runner: sc.runner, spirit: sc.spirit })), voice: C.voice.map(v => ({ ...v })) }; FIRST = 'chen';
    buildSegs(C.cuts || cfg0); buildWin();
    songMusic = track(songBuf(C.song)).then(m => (music = m));
    if (preview) preview.g.gain.setTargetAtTime(0.6, AC.currentTime, 0.05);   // 响度校正已换成这首，试听音量跟着换算
    const extra = [...new Set([...Object.values(SWAPV).map(r => r[1]), ...Object.values(MILE_DEF).flatMap(D => [50, 100, 150, 200].map(N => D[N][0]).concat(D.reply[1]))])].filter(f => !VBUF[f]);
    assets = Promise.all([common, songMusic, ...C.voice.concat(Object.values(SEL_V)).map(v => track(getBuf(BASE + v.file).then(b => (v.buf = b)))),
      ...extra.map(f => track(getBuf(BASE + 'audio/voice_lines/' + f + '.wav').then(b => (VBUF[f] = b)).catch(() => null)))])
      .then(() => { for (const v of ORIG.voice) { const o = C.voice.find(x => x.t === v.t && x.file === v.file); if (o) v.buf = o.buf; } for (const sg of SEGS) sg.aud = csAud[sg.audK]; ASSETS_OK = true; });
  }
  // 后台加载进度 0..1（音频按个数、图片按张数）
  const assetProg = () => { const L = window.__load, it = L.total - imgT0, id = L.done - imgL0;
    return ASSETS_OK ? 1 : (loaded + Math.max(0, id)) / Math.max(1, total + Math.max(it, 1)); };
  const LIVE = new Set();
  const play = (buf, when, out, offset = 0, dur) => { if (!buf) return;
    const late = Math.max(0, AC.currentTime - when); if (offset + late >= buf.duration || (dur != null && late >= dur)) return;
    const s = AC.createBufferSource(); s.buffer = buf; s.connect(out); LIVE.add(s); s.onended = () => LIVE.delete(s);
    s.start(Math.max(AC.currentTime, when), offset + late, dur != null ? dur - late : undefined); return s; };

  // ---------- 过场视频 ----------
  const mkVideo = src => { const v = document.createElement('video'); v.src = window.__pre(BASE + 'video/cutscene/' + src); v.muted = true; v.playsInline = true; v.preload = 'none';
    v.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;opacity:0;pointer-events:none;background:#fff'; stage.appendChild(v); return v; };
  function buildSegs(cfg) {
    for (const sg of SEGS) sg.v.remove(); SEGS = [];
    C.scenes.filter(s => s.id === 'cutscene').forEach((s, k) => {
    const c = cfg[String(k + 1)] || {}; let start = s.t0;
    const T = FIRST === 'tang' && k === 0 && csAud[4];   // 汤汤先上：第一段过场换成“汤汤被掀飞、陈千语顶上”
    if (c.pre) { SEGS.push({ v: mkVideo(T ? c.pre.replace('.mp4', '_t.mp4') : c.pre), t0: c.pre_t0, t1: c.pre_t0 + c.pre_len, src: 0, fi: 0, fo: 0, audK: T ? 3 : 0, ain: 0 }); start = c.pre_t0 + c.pre_len; }
    SEGS.push({ v: mkVideo(T ? 'cs1_t.mp4' : `cs${k + 1}.mp4`), t0: start, t1: s.t1, src: c.in || 0, fi: 0.3, fo: 0.3, audK: T ? 4 : k === 0 ? 1 : 2, ain: c.in || 0 });
    });
  }
  const syncVideos = t => {
    for (const s of SEGS) {
      if (!s.req && t > s.t0 - 60) { s.req = true; s.v.preload = 'auto'; s.v.load(); }   // 提前一分钟开始下载，别和开局抢带宽
      const want = s.src + (t - s.t0), on = t >= s.t0 && t < s.t1 + 0.034;
      if (!on) { if (!s.v.paused) s.v.pause(); s.v.style.opacity = 0;
        if (t > s.t0 - 1.5 && t < s.t0 && Math.abs(s.v.currentTime - s.src) > 0.05) s.v.currentTime = s.src;   // 提前定位，免得开播卡顿
        continue; }
      const d = s.v.duration || 99;
      if (want >= d - 0.05) { if (!s.v.paused) s.v.pause(); }
      else { if (s.v.paused) s.v.play().catch(() => {}); if (Math.abs(s.v.currentTime - want) > 0.12) s.v.currentTime = want; }
      const a = t - s.t0, b = s.t1 - t;
      s.v.style.opacity = Math.min(s.fi ? clamp(a / s.fi, 0, 1) : 1, s.fo ? clamp(b / s.fo, 0, 1) : 1);
    }
  };

  // ---------- 时钟 ----------
  let T0 = null;
  const now = () => T0 == null ? -1 : AC.currentTime - (AC.outputLatency || AC.baseLatency || 0) - T0 - OFFSET;
  window.__now = now;   // 调试用

  function start(FROM) {
    mileFired.clear(); milePend.clear();
    if (T0 != null) return;
    AC.resume(); phase = 'game';
    T0 = AC.currentTime + 0.4 - FROM;
    for (const n of C.notes) if (n.t < FROM) { n.result = n.kind === 'pick' ? 'pick' : 'perfect'; n.jt = n.t; n.presses = n.hits || 0; n.done = true; }
    play(music, T0, MUS);
    for (const v of C.voice) if (v.t >= FROM) play(v.buf, T0 + v.t, VOX);
    // 过场音效（和成片混音同一套时间）
    for (const s of SEGS) if (s.aud) play(s.aud, T0 + s.t0, SFXB, s.ain, s.t1 - s.t0);
    // 自动收集 / 躲避的音效提前排好
    for (const n of C.notes) {
      if (n.kind === 'pick') play(SFX.pick, T0 + n.t, SFXB);
      else if (n.kind === 'heart') play(SFX.heart, T0 + n.t, SFXB);
      else if (n.kind === 'spike') play(SFX.whoosh, T0 + n.t - 0.15, SFXB);
      else if (n.kind === 'dodge' && !n.parry) play(SFX.whoosh, T0 + n.t - 0.1, SFXB);
    }
  }

  // ---------- 判定 ----------
  const held = { air: false, ground: false };
  const hitSfx = (who, lane) => play(SFX[`hit_${who}_${lane}`], AC.currentTime, SFXB);
  window.__empty = [];
  function press(lane) {
    if (phase !== 'game') return;
    held[lane] = true;
    const t = now();
    if (lane === 'air') {   // 地刺：落地前 0.35 秒内按“上”就算跳过（不占用这一下的打击）
      const sp = C.notes.find(n => n.kind === 'spike' && !n.result && t >= n.t - 0.35 && t <= n.t + 0.1);
      if (sp) { sp.result = 'pass'; sp.jt = sp.t; sp.jumpT = t; }
    }
    const m = C.notes.find(n => n.kind === 'mash' && t >= n.t - 0.08 && t <= n.t2);
    if (m) { m.presses++; m.lastPress = t; if (!m.result) { m.result = 'perfect'; m.jt = m.t; } hitSfx(whoOf(m, lane), lane); return; }
    let best = null;
    for (const n of C.notes) {
      if (n.t > t + WINDOW) break;
      if (!JUDGED(n) || n.result || n.lane !== lane || Math.abs(n.t - t) > WINDOW) continue;
      if (!best || n.t < best.t) best = n;
    }
    if (!best) {   // 没有音符：照样出招（空挥），只有挥空的音效
      const sc = sceneAt(t);
      if (['run', 'boss1', 'boss2'].includes(sc.id) && t > sc.t0 + 0.9) {
        const e = window.__empty, last = e.findLast(o => o.lane === lane); if (!last || t - last.t > 0.06) /* 只对同一个键去抖：上下同时按两下都要记 */ { e.push({ t, lane }); play(SFX.whoosh, AC.currentTime, SWING); }
      }
      return;
    }
    const d = Math.abs(best.t - t);
    best.result = d <= PERFECT ? 'perfect' : d <= GREAT ? 'great' : 'great'; best.jt = t;
    if (best.kind === 'hold') { best.hj = best.result === 'great' ? 'GREAT' : 'PERFECT'; best.heldLane = lane; }
    hitSfx(whoOf(best, lane), lane);
  }
  function release(lane) {
    if (!held[lane] || phase !== 'game') { held[lane] = false; return; }
    held[lane] = false;
    const t = now();
    for (const n of C.notes) if (n.kind === 'hold' && n.heldLane === lane && n.result && n.result !== 'miss' && t < n.t2 - 0.12 && t > n.t) {
      n.result = 'miss'; n.miss = 'late'; n.rt = t; onMiss(n, t);
    }
  }

  // ---------- 玩家打漏：失误音效 + 搭档吐槽（冷却 8 秒，不和剧本台词撞） ----------
  let lastTease = -99;
  const TEASES = {
    chen: [[['chen_ouch', 'chen', '哎哟！', 0], ['tang_slow', 'tang', '慢半拍啦，小青龙！', 0.7]]],
    tang: [[['tang_wa', 'tang', '呜哇——！', 0], ['chen_blown', 'chen', '喂，大当家，被吹飞啦？', 1.1]],
           [['tang_jam', 'tang', '卡壳了！', 0], ['chen_jam', 'chen', '卡壳了？还嘴硬！', 0.9]],
           [['chen_soaked', 'chen', '噗——落汤鸡大当家！', 0.2]],
           [['chen_sit', 'chen', '哎呀，摔了个屁股墩儿？', 0.2], ['tang_again', 'tang', '哼！再来！', 2.2]]],
    tangT: [[['tang_wa', 'tang', '呜哇——！', 0], ['chen_sit', 'chen', '哎呀，摔了个屁股墩儿？', 1.1]],
            [['tang_jam', 'tang', '卡壳了！', 0], ['chen_jam', 'chen', '卡壳了？还嘴硬！', 0.9]],
            [['chen_sit', 'chen', '哎呀，摔了个屁股墩儿？', 0.2], ['tang_again', 'tang', '哼！再来！', 2.2]]],
    chenT: [[['tang_slow', 'tang', '慢半拍啦，小青龙！', 0.2], ['chen_again', 'chen', '哼！再来！', 2.0]]],
  };
  function onMiss(n, t) {
    play(SFX.miss, AC.currentTime, SFXB);
    const who = whoOf(n, n.lane), sc = sceneAt(t);
    if (t - lastTease < 8 || !['run', 'boss1', 'boss2'].includes(sc.id)) return;
    if (C.voice.some(v => !v.player && v.t > t - 1 && v.t < t + 4)) return;
    const dragonish = sc.boss === 'dragon' || sc.boss_far;
    const set = who === 'chen' ? TEASES.chen.concat(FIRST === 'tang' ? TEASES.chenT : []) : dragonish ? TEASES.tang : TEASES.tangT, pick = set[Math.floor(Math.random() * set.length)];
    if (pick.some(([f]) => !TEASE[f])) return;
    lastTease = t;
    for (const [f, w, s, dt] of pick) {
      const v = { t: t + 0.05 + dt, who: w, text: s, dur: TEASE[f].duration + 0.25, player: true };
      C.voice.push(v); play(TEASE[f], T0 + v.t, VOX);
    }
  }

  // 自动演示：?play&auto 电脑替你按（也用来自测判定）；&auto=60 表示每个音符有 60% 打中率
  const AUTOPLAY = Q.has('auto') ? (+Q.get('auto') || 100) / 100 : 0;
  function autoplay(t) {
    for (const n of C.notes) {
      if (n.t > t + 0.05) break;
      if (n.kind === 'spike' && !n.result && !n.autoSkip && t >= n.t - 0.15) { if (Math.random() < AUTOPLAY) { press('air'); release('air'); } else n.autoSkip = true; }
      if (n.kind === 'mash' && t >= n.t && t <= n.t2 && t - (n.lastPress ?? -9) > 0.09) press(n.lane === 'air' ? 'air' : 'ground');
      if (JUDGED(n) && !n.result && !n.autoSkip && t >= n.t - 0.012 && t - n.t < WINDOW) {
        if (Math.random() < AUTOPLAY) { press(n.lane); if (n.kind !== 'hold') release(n.lane); } else n.autoSkip = true;
      }
      if (n.kind === 'hold' && n.heldLane && held[n.heldLane] && t >= n.t2 - 0.02) release(n.heldLane);
    }
  }
  function update(t) {
    if (AUTOPLAY) autoplay(t);
    for (const n of C.notes) {
      if (n.t > t + 0.2) break;
      if (n.result) {
        if (n.kind === 'hold' && n.result !== 'miss' && !n.done && t >= n.t2) { n.done = true; hitSfx(whoOf(n, n.lane), n.lane); }
        continue;
      }
      if (n.kind === 'spike' && t > n.t + 0.1) {   // 没跳：按住空中长按也算在天上
        if (held.air) { n.result = 'pass'; n.jt = n.t; n.jumpT = n.t - 0.2; }
        else { n.result = 'miss'; n.miss = 'knock'; n.jt = n.t; onMiss(n, t); }
        continue;
      }
      if (JUDGED(n) && t > n.t + WINDOW) { n.result = 'miss'; n.miss = 'late'; n.jt = n.t + WINDOW; onMiss(n, t); }
      else if (AUTO(n) && t >= n.t) { n.result = n.kind === 'spike' ? 'pass' : n.kind === 'pick' ? 'pick' : 'perfect'; n.jt = n.t; }
      else if (n.kind === 'mash' && t >= n.t) { n.result = 'perfect'; n.jt = n.t; }
    }
  }

  // ---------- 流程：标题 → 选人（←/→ 切换，ENTER 开始）→ 游戏 ⇄ 暂停 → 结算 / 失败 ----------
  let phase = 'title';
  // 无敌模式：血量见底也不判失败（想看完下半场时用）。G 键或选人界面左上的开关切换，记在本机
  let GOD = Q.has('god') || localStorage.getItem('ep2_god') === '1';
  const toggleGod = () => { GOD = !GOD; localStorage.setItem('ep2_god', GOD ? '1' : '0'); play(SFX.pick, AC.currentTime, SFXB); };
  const GOD_BTN = [50, 130, 330, 70];
  const FROM_Q = +Q.get('from') || 0;
  // ---------- 练习场：没有音符、没有剧情，一直跑，随便按看出招跟不跟手（T 换人） ----------
  let PRACTICE = false, PR_T0 = 6.5;
  function setupPractice(first) {
    PRACTICE = true; FIRST = first; PR_T0 = C.scenes[0].t1 + 0.05; prMode = 0;
    const other = first === 'tang' ? 'chen' : 'tang';
    C.notes = []; C.voice = []; MILE = []; C.fever = [];
    C.scenes = [C.scenes[0], { id: 'run', t0: C.scenes[0].t1, t1: C.dur + 1, bg: 'wuling_city', runner: first, spirit: other }];
    for (const sg of SEGS) sg.v.remove(); SEGS = [];
  }
  async function startPractice(first) {
    phase = 'wait'; stopPreview(0.2);
    await prepareSong(); setupPractice(first); await assets; start(PR_T0);
  }
  function practiceHud(t) {
    text(TOUCH ? '练习场 · 左半屏 = 上　右半屏 = 下　两边一起按 = 范围攻击' : '练习场 · ↑ 跳 / 空中攻击　↓ 地面攻击（在空中按 ↓ = 下劈）　↑↓ 一起 = 范围攻击　T 换人　Esc 退出',
      W / 2, 150, 34, '#ffe14d', '#3a0a7a', 6);
    const [x, y, w, h] = PR_CHIP; g.save(); g.fillStyle = 'rgba(20,6,60,.7)'; g.strokeStyle = '#ffe14d'; g.lineWidth = 3; g.beginPath(); g.roundRect(x, y, w, h, 32); g.fill(); g.stroke(); g.restore();
    text((TOUCH ? '敌人：' : '敌人（M 切换）：') + PR_MODES[prMode][1], x + w / 2, y + h / 2, 32, '#fff', '#3a0a7a', 5);
    if (t > C.dur - 3) { start(PR_T0); practiceNotes(PR_T0 + 1.5); }   // 一首放完从头再跑
  }
  function practiceSwap() { const sc = C.scenes[1]; [sc.runner, sc.spirit] = [sc.spirit, sc.runner]; FIRST = sc.runner;
    for (const n of C.notes) if (!n.result) n.who = FIRST;
    play(SFX.whoosh, AC.currentTime, SWING); }
  // 练习场敌人：M 切换（触屏点顶上的模式条）
  const PR_MODES = [['none', '没有敌人'], ['ground', '只有地面'], ['air', '只有空中'], ['alt', '上下交替'], ['double', '上下同时（双押）'], ['chain', '三连段（挨得近）']];
  let prMode = 0;
  function practiceNotes(from) {
    const keep = C.notes.filter(n => n.t < from || n.result);
    const B = C.beat, mode = PR_MODES[prMode][0], out = [];
    const mk = (t, lane, extra) => out.push({ t, lane, kind: 'tap', enemy: lane === 'air' ? 'bullet' : 'mob', who: FIRST, presses: 0, ...extra });
    let t = Math.ceil((from - C.bar0) / B) * B + C.bar0, k = 0;
    for (; t < C.dur - 4; k++) {
      if (mode === 'ground') { mk(t, 'ground'); t += B; }
      else if (mode === 'air') { mk(t, 'air'); t += B; }
      else if (mode === 'alt') { mk(t, k % 2 ? 'ground' : 'air'); t += B; }
      else if (mode === 'double') { mk(t, 'air', { double: true }); mk(t, 'ground', { double: true }); t += 2 * B; }
      else if (mode === 'chain') { const ln = k % 3 === 2 ? 'air' : 'ground'; for (let j = 0; j < 3; j++) mk(t + j * B / 2, ln); t += 3 * B; }
      else break;
    }
    C.notes = keep.concat(out).sort((a, b) => a.t - b.t); C.notes.forEach((n, i) => n.i = i);
  }
  function practiceMode(d = 1) { prMode = (prMode + d + PR_MODES.length) % PR_MODES.length; practiceNotes(now() + 1.6); play(SFX.pick, AC.currentTime, SFXB); }
  const PR_CHIP = [660, 185, 600, 64];
  const ORDER = ['chen', 'tang'];
  let selT0 = 0, selVoice = null, preview = null;
  const selClock = () => performance.now() / 1000 - selT0;
  function say(who, at) {
    const v = SEL_V[who]; if (!v || !v.buf) return;
    try { selVoice?.stop(); } catch (e) {}
    selVoice = play(v.buf, AC.currentTime + 0.25, VOX);
    window.__sel.line = { t: at + 0.25, dur: v.dur, text: v.text };
  }
  function enterSelect() {
    AC.resume(); phase = 'select'; selT0 = performance.now() / 1000;
    window.__sel = { cur: 'chen', prev: null, dir: 1, swT: 0, prevT0: 0, line: null, goT: null, clock: 0 };
    say('chen', 0.3);
    startPreview();
  }
  function startPreview() {   // 选人时放一段副歌试听（循环），淡入；音乐还没下完就等下完再放
    if (!music) { assets.then(() => { if (phase === 'select') startPreview(); }); return; }
    if (preview) return;
    preview = AC.createBufferSource(); preview.buffer = music; preview.loop = true;
    const A = C.bar0, B = Math.min(music.duration, A + 16 * C.beat * 4); preview.loopStart = A; preview.loopEnd = B;
    const pg = AC.createGain(); pg.gain.setValueAtTime(0, AC.currentTime); pg.gain.linearRampToValueAtTime(0.6, AC.currentTime + 1);
    preview.connect(pg); pg.connect(MUS); preview.start(AC.currentTime, A); preview.g = pg;
  }
  function switchChar(dir) {
    const S = window.__sel, c = selClock();
    if (c - S.swT < 0.3) return;
    const next = ORDER[(ORDER.indexOf(S.cur) + dir + ORDER.length) % ORDER.length];
    Object.assign(S, { prev: S.cur, prevT0: S.swT, cur: next, dir, swT: c });
    play(SFX.whoosh, AC.currentTime, SFXB); say(next, c);
  }
  let pendingStart = false;
  function backFromSelect() {   // 选人 → 回选曲（试听音乐不断）
    try { selVoice?.stop(); } catch (e) {}
    pendingStart = false; window.__sel = null; phase = 'songs'; play(SFX.whoosh, AC.currentTime, SWING);
  }
  function confirmSelect() {
    if (!ASSETS_OK) { if (!pendingStart) { pendingStart = true; play(SFX.pick, AC.currentTime, SFXB); assets.then(() => phase === 'select' && confirmSelect()); } return; }
    const S = window.__sel, c = selClock(), FROM = SEL_T1 - 1.0, d = c - FROM;
    // 把选人画面的时间换算到游戏时间轴：ENTER 闪一下 → 白闪 → 开跑
    S.swT -= d; S.prevT0 -= d; if (S.line) S.line.t -= d; S.goT = FROM; S.clock = null;
    if (preview) { preview.g.gain.setTargetAtTime(0, AC.currentTime, 0.12); preview.stop(AC.currentTime + 0.6); }
    play(SFX.pick, AC.currentTime, SFXB);
    applyOrder(S.cur);
    start(FROM);
  }

  // 暂停：挂起整个音频时钟（音乐、台词、判定时间一起停），恢复前 3-2-1 倒数
  let frozenT = 0, cdT0 = 0;
  function pauseGame() {
    if (phase !== 'game' || now() >= C.dur - 0.5) return;
    frozenT = Math.max(0, now()); phase = 'paused'; AC.suspend();
    for (const s of SEGS) s.v.pause();
    held.air = held.ground = false;
  }
  function resumeGame() { if (phase === 'paused') { phase = 'countdown'; cdT0 = performance.now(); } }

  // 失败：任一角色血量见底
  let failT = 0, failWho = 'chen', failSt = null;
  function fail(t, st) {
    phase = 'failed'; frozenT = t; failT = performance.now(); failSt = st;
    failWho = st.hp.chen <= 0 ? 'chen' : 'tang';
    master.gain.setTargetAtTime(0, AC.currentTime, 0.25);
    for (const s of SEGS) s.v.pause();
    const solo = AC.createGain(); solo.gain.value = 1.1; solo.connect(AC.destination);   // 主音轨已静音，惨叫单走一路
    play(TEASE[failWho === 'chen' ? 'chen_ouch' : 'tang_wa'], AC.currentTime + 0.5, solo);
  }

  // ---------- 重开：清掉判定和排好的声音，从选人结束处重新开跑（不刷新页面，免得网慢时重新下载） ----------
  function restart() {
    for (const s of LIVE) { try { s.stop(); } catch (e) {} } LIVE.clear();
    master.gain.cancelScheduledValues(AC.currentTime); master.gain.value = 1;
    for (const n of C.notes) { for (const k of ['result', 'miss', 'jt', 'rt', 'hj', 'heldLane', 'done', 'lastPress', 'autoSkip', 'parried', 'jumpT']) delete n[k]; n.presses = 0; }
    C.voice = C.voice.filter(v => !v.player);
    window.__empty.length = 0; lastTease = -99; held.air = held.ground = false; pendingStart = false; pt.clear();
    for (const sg of SEGS) { sg.v.pause(); sg.v.style.opacity = 0; }
    for (const k in gs) if (gs[k] === 'dropped' && k !== 'select') delete gs[k];   // 释放过的动画组按进度重新加载（选人立绘不用再下）
    gs.select = 'dropped';
    T0 = null; AC.resume();
    start(PRACTICE ? PR_T0 : window.__sel ? SEL_T1 - 1.0 : FROM_Q);
  }
  const canRestart = () => ['game', 'paused', 'countdown', 'failed'].includes(phase);
  // ---------- 回选曲：停掉一切，释放 Boss / 结算动画，重新进选曲画面 ----------
  function toSongs() {
    PRACTICE = false;
    for (const s of LIVE) { try { s.stop(); } catch (e) {} } LIVE.clear();
    stopPreview(0.2); pvIdx = -1;
    master.gain.cancelScheduledValues(AC.currentTime); master.gain.value = 1;
    window.__empty.length = 0; lastTease = -99; held.air = held.ground = false; pendingStart = false; pt.clear();
    for (const sg of SEGS) { sg.v.pause(); sg.v.style.opacity = 0; }
    for (const grp of ['boss1', 'boss2', 'victory']) window.dropAnims(KEYS_OF(grp));
    for (const k in gs) delete gs[k];
    window.loadAnims(KEYS_OF('select'), true);
    T0 = null; window.__sel = null; AC.resume(); phase = 'songs';
  }

  // ---------- 按键设置（电脑）：上 / 下各两个键，存在本机；方向键 ↑ ↓ 始终可用 ----------
  const DEF_KEYS = { air: ['KeyF', 'KeyD'], ground: ['KeyJ', 'KeyK'] };
  const RESERVED = ['KeyR', 'KeyP', 'KeyG', 'KeyC', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab'];
  let BIND; try { BIND = JSON.parse(localStorage.getItem('ep2_keys')); } catch (e) {}
  if (!BIND || !BIND.air || !BIND.ground) BIND = JSON.parse(JSON.stringify(DEF_KEYS));
  let KEYS = {};
  const rebuildKeys = () => { KEYS = { ArrowUp: 'air', ArrowDown: 'ground' }; for (const l of ['air', 'ground']) for (const k of BIND[l]) if (k) KEYS[k] = l; };
  rebuildKeys();
  const keyName = c => !c ? '—' : ({ Space: '空格', Enter: '回车', ShiftLeft: '左Shift', ShiftRight: '右Shift', ControlLeft: '左Ctrl', ControlRight: '右Ctrl',
    AltLeft: '左Alt', AltRight: '右Alt', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', BracketLeft: '[', BracketRight: ']',
    Backslash: '\\', Minus: '-', Equal: '=', Backquote: '`' })[c] || c.replace(/^Key|^Digit|^Numpad/, m => m === 'Numpad' ? '小键盘' : '');
  const keysText = l => BIND[l].filter(Boolean).map(keyName).concat(l === 'air' ? '↑' : '↓').join(' / ');
  let waitKey = null;   // [lane, slot]：正在等玩家按新键
  const KB_SLOT = (li, i) => [820 + i * 300, 360 + li * 190, 260, 120];
  const KB_RESET = [560, 820, 380, 100], KB_DONE = [1000, 820, 380, 100], KB_BTN = [50, 215, 330, 70];
  function openKeys() { if (TOUCH) return; phase = 'keys'; waitKey = null; }
  function setKey(code) {
    const [l, i] = waitKey; waitKey = null;
    if (RESERVED.includes(code)) return;
    for (const L of ['air', 'ground']) BIND[L] = BIND[L].map(k => k === code ? null : k);
    BIND[l][i] = code; localStorage.setItem('ep2_keys', JSON.stringify(BIND)); rebuildKeys();
    play(SFX.pick, AC.currentTime, SFXB);
  }
  function keysScreen() {
    dim(0.85);
    text('按键设置', W / 2, 220, 90, '#fff', '#ff3fa8', 12);
    [['air', '上（空中）', '#5fd3ff'], ['ground', '下（地面）', '#ff5fc8']].forEach(([l, lab, col], li) => {
      text(lab, 640, 360 + li * 190 + 78, 56, col, '#1a0b3d', 8);
      for (let i = 0; i < 2; i++) {
        const [x, y, w, h] = KB_SLOT(li, i), wait = waitKey && waitKey[0] === l && waitKey[1] === i;
        g.save(); g.fillStyle = wait ? '#ffe14d' : 'rgba(255,255,255,.12)'; g.beginPath(); g.roundRect(x, y, w, h, 20); g.fill();
        g.lineWidth = 5; g.strokeStyle = col; g.stroke(); g.restore();
        text(wait ? '按新键…' : keyName(BIND[l][i]), x + w / 2, y + h / 2, wait ? 44 : 60, wait ? '#7a1fff' : '#fff', '#1a0b3d', 6);
      }
      text(l === 'air' ? '+ ↑' : '+ ↓', 1460, 360 + li * 190 + 80, 52, '#cfc6ff', '#1a0b3d', 6);
    });
    button(KB_RESET, '恢复默认', '#5a3cc8'); button(KB_DONE, '完成（Esc）', '#ff3fa8');
    text('点格子再按想用的键；方向键 ↑ ↓ 始终可用。R / P / G / C / Esc / 左右方向键 留给菜单，不能绑定', W / 2, 1000, 30, '#cfc6ff', '#1a0b3d', 5);
  }

  // ---------- 输入 ----------
  const OK = c => c === 'Enter' || c === 'Space' || c === 'NumpadEnter';
  function goFullscreen() {
    if (!TOUCH || document.fullscreenElement) return;
    const el = document.documentElement, rq = el.requestFullscreen || el.webkitRequestFullscreen;
    try { const p = rq && rq.call(el, { navigationUI: 'hide' }); p && p.then && p.then(() => screen.orientation?.lock?.('landscape')).catch(() => {}); } catch (e) {}
  }
  // 浏览器要等玩家先操作一次才让放声音：第一次按键 / 点屏幕时解锁（手机顺便全屏）
  const unlock = () => { AC.resume(); goFullscreen(); if (AC.state === 'running') { removeEventListener('pointerdown', unlock, true); removeEventListener('keydown', unlock, true); } };
  addEventListener('pointerdown', unlock, true); addEventListener('keydown', unlock, true);
  function begin() { goFullscreen(); AC.resume();
    if (Q.has('practice')) { startPractice(Q.get('first') === 'tang' ? 'tang' : 'chen'); return; }
    if (FROM_Q || Q.get('song')) { prepareSong().then(() => FROM_Q ? (phase = 'wait', assets.then(() => { if (Q.get('first')) applyOrder(Q.get('first')); start(FROM_Q); })) : enterSelect()); phase = 'wait'; }
    else phase = 'songs'; }
  async function confirmSong() { phase = 'wait'; play(SFX.pick, AC.currentTime, SFXB); await prepareSong(); enterSelect(); }
  addEventListener('keydown', e => {
    if (e.repeat) return;
    const c = e.code;
    if (phase === 'keys') {
      e.preventDefault();
      if (waitKey) { if (c === 'Escape') waitKey = null; else setKey(c); }
      else if (c === 'Escape' || OK(c)) phase = 'select';
      return;
    }
    if (phase === 'settings') {
      e.preventDefault(); const k = VOL_ROWS[volRow][0];
      const nR = VOL_ROWS.length;
      if (c === 'ArrowUp') volRow = (volRow + nR - 1) % nR; else if (c === 'ArrowDown') volRow = (volRow + 1) % nR;
      else if (c === 'ArrowLeft') setVol(k, VOL[k] - (k === 'dim' ? 0.05 : 0.1)); else if (c === 'ArrowRight') setVol(k, VOL[k] + (k === 'dim' ? 0.05 : 0.1));
      else if (c === 'Escape' || OK(c) || c === 'KeyV') phase = volBack;
      return;
    }
    if (c === 'KeyV' && (phase === 'songs' || phase === 'paused')) { openSettings(phase); return; }
    if (c === 'KeyT' && phase === 'game' && PRACTICE) { practiceSwap(); return; }
    if (c === 'KeyM' && phase === 'game' && PRACTICE) { practiceMode(1); return; }
    if (c === 'KeyP' && phase === 'songs') { startPractice('chen'); return; }
    if (c === 'KeyQ' && phase === 'paused') { toSongs(); return; }
    if ((c === 'Escape' || c === 'KeyQ') && phase === 'failed') { if (performance.now() - failT > FAIL_LOCK) toSongs(); return; }
    if ((c === 'Escape' || c === 'KeyQ' || OK(c)) && phase === 'game' && endReady()) { toSongs(); return; }
    if (c === 'KeyG' && (phase === 'title' || phase === 'select' || phase === 'paused')) { toggleGod(); return; }
    if (c === 'KeyC' && phase === 'select') { openKeys(); return; }
    if (c === 'KeyR' && canRestart()) { e.preventDefault(); if (phase !== 'failed' || performance.now() - failT > FAIL_LOCK) restart(); return; }
    if (phase === 'title') { if (KEYS[c] || OK(c)) { e.preventDefault(); begin(); } return; }
    if (phase === 'songs') {
      e.preventDefault();
      if (c === 'ArrowLeft' || c === 'KeyA') moveSong(-1);
      else if (c === 'ArrowRight' || c === 'KeyD') moveSong(1);
      else if (c === 'ArrowUp' || c === 'KeyW') setDiff(Math.min(2, diffIdx + 1));
      else if (c === 'ArrowDown' || c === 'KeyS') setDiff(Math.max(0, diffIdx - 1));
      else if (OK(c)) confirmSong();
      return;
    }
    if (phase === 'select') {
      if (c === 'Escape' || c === 'Backspace') { e.preventDefault(); backFromSelect(); return; }
      if (c === 'ArrowLeft' || c === 'KeyA') switchChar(-1);
      else if (c === 'ArrowRight' || c === 'KeyD') switchChar(1);
      else if (OK(c) || KEYS[c]) confirmSelect();
      else return;
      e.preventDefault(); return;
    }
    if (phase === 'paused') { if (c === 'Escape' || c === 'KeyP' || OK(c)) resumeGame(); e.preventDefault(); return; }
    if (phase === 'failed') { if (OK(c) && performance.now() - failT > FAIL_LOCK) restart(); return; }
    if (phase !== 'game') return;
    if (c === 'Escape' || c === 'KeyP') { pauseGame(); e.preventDefault(); return; }
    const lane = KEYS[c]; if (!lane) return;
    e.preventDefault(); press(lane);
  });
  addEventListener('keyup', e => { const lane = KEYS[e.code]; if (lane) release(lane); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) pauseGame(); });
  addEventListener('blur', () => pauseGame());

  // 画面坐标（1920×1080）
  const PB = { x: W - 80, y: 70, r: 44 };                       // 暂停按钮
  const FAIL_RETRY = [440, 860, 500, 100], FAIL_SONGS = [980, 860, 500, 100], FAIL_LOCK = 1500;   // 失败后 1.5 秒内不认输入（还在狂按的手别把画面点掉）
  // 结算页底部按钮在结算开始 3.3 秒后画出来（drawVictory 的 bb），从那时起就能点，不用等整首歌放完
  const endReady = () => { const t = now(), sc = sceneAt(Math.min(t, C.dur)); return sc.id === 'victory' && t - sc.t0 > 3.4; };
  const END_RETRY = [0, 1020, 340, 60], END_SONGS = [W - 340, 1020, 340, 60];             // 结算页底部「重新开始 / 继续」
  const BTN_RESUME = [660, 500, 600, 100], BTN_RETRY = [660, 620, 600, 100], BTN_SONGS = [660, 740, 600, 100], BTN_VOL = [660, 860, 600, 100];
  const inR = (x, y, [bx, by, bw, bh]) => x >= bx && x <= bx + bw && y >= by && y <= by + bh;
  const pt = new Map();
  stage.addEventListener('pointerdown', e => {
    e.preventDefault();
    const r = stage.getBoundingClientRect(), x = (e.clientX - r.left) / r.width * W, y = (e.clientY - r.top) / r.height * H;
    if (phase === 'title') { begin(); return; }
    { const p = fsPos(); if (p && FS_OK() && Math.hypot(x - p.x, y - p.y) < 64) { goFullscreen(); return; } }
    if (phase === 'game' && PRACTICE && inR(x, y, PR_CHIP)) { practiceMode(1); return; }
    if (phase === 'songs') {
      if (inR(x, y, SET_BTN)) { openSettings('songs'); return; }
      if (inR(x, y, PRAC_BTN)) { startPractice('chen'); return; }
      if (inR(x, y, SONG_GO)) { confirmSong(); return; }
      for (let i = 0; i < 3; i++) { const [dx, dy] = DIFF_C(i); if (Math.hypot(x - dx, y - dy) < 90) { setDiff(i); return; } }
      if (y > 150 && y < 680) { if (x < COV.x - COV.s / 2 - 20) moveSong(-1); else if (x > COV.x + COV.s / 2 + 20) moveSong(1); else confirmSong(); }
      return;
    }
    if (phase === 'settings') {
      if (inR(x, y, VOL_DONE)) { phase = volBack; return; }
      VOL_ROWS.forEach(([k, , mx], i) => { const [bx, by, bw, bh] = VOL_BAR(i);
        if (y >= by - 10 && y <= by + bh + 10 && x >= bx - 40 && x <= bx + bw + 40) { volRow = i; setVol(k, (x - bx) / bw * mx); } });
      return;
    }
    if (phase === 'keys') {
      if (inR(x, y, KB_RESET)) { BIND = JSON.parse(JSON.stringify(DEF_KEYS)); localStorage.removeItem('ep2_keys'); rebuildKeys(); waitKey = null; }
      else if (inR(x, y, KB_DONE)) phase = 'select';
      else { waitKey = null; for (const li of [0, 1]) for (const i of [0, 1]) if (inR(x, y, KB_SLOT(li, i))) waitKey = [li ? 'ground' : 'air', i]; }
      return;
    }
    if (phase === 'select') {
      if (x < 700 && y > 990) { backFromSelect(); return; }   // 左下 BGM 栏
      if (inR(x, y, GOD_BTN)) toggleGod();
      else if (!TOUCH && inR(x, y, KB_BTN)) openKeys();
      else if (x > 1460 && y > 960) confirmSelect();
      else if (x < 420) switchChar(-1);
      else if (x > 900 && x < 1300 && y > 420 && y < 700) switchChar(1);
      return;
    }
    if (phase === 'paused') { if (inR(x, y, BTN_RESUME)) resumeGame(); else if (inR(x, y, BTN_RETRY)) restart();
      else if (inR(x, y, BTN_SONGS)) toSongs(); else if (inR(x, y, BTN_VOL)) openSettings('paused'); return; }
    if (phase === 'failed') { if (performance.now() - failT > FAIL_LOCK) { if (inR(x, y, FAIL_RETRY)) restart(); else if (inR(x, y, FAIL_SONGS)) toSongs(); } return; }
    if (phase !== 'game') return;
    if (Math.hypot(x - PB.x, y - PB.y) < PB.r + 20 && ['run', 'boss1', 'boss2'].includes(sceneAt(now()).id)) { pauseGame(); return; }
    if (endReady()) { if (inR(x, y, END_RETRY)) restart(); else if (inR(x, y, END_SONGS)) toSongs(); return; }
    const lane = x < W / 2 ? 'air' : 'ground';
    pt.set(e.pointerId, lane); vbDown[lane] = performance.now(); press(lane);
  });
  const up = e => { const lane = pt.get(e.pointerId); if (lane) { pt.delete(e.pointerId); if (![...pt.values()].includes(lane)) release(lane); } };
  addEventListener('pointerup', up); addEventListener('pointercancel', up);
  stage.style.touchAction = 'none';
  document.body.style.cssText += ';user-select:none;-webkit-user-select:none;-webkit-touch-callout:none;-webkit-tap-highlight-color:transparent';
  addEventListener('contextmenu', e => e.preventDefault());

  // ---------- 画面 ----------
  const PHONE = matchMedia('(pointer: coarse)').matches;   // 主输入是手指：手机 / 平板（带触屏的笔记本不算）
  let TOUCH = PHONE;                                          // 任何一次触摸之后也显示虚拟按钮
  stage.addEventListener('pointerdown', e => { if (e.pointerType === 'touch') TOUCH = true; }, true);
  const vbDown = { air: -1e9, ground: -1e9 };
  function vButtons() {   // 手机虚拟按钮：左下 ↑（空中）、右下 ↓（地面）；整块半屏都能按，按钮只是提示
    for (const [lane, x, lab, col] of [['air', 170, '↑', '#5fd3ff'], ['ground', W - 170, '↓', '#ff5fc8']]) {
      const on = held[lane] || performance.now() - vbDown[lane] < 90, r = on ? 118 : 110;
      g.save(); g.globalAlpha = on ? 0.75 : 0.38;
      g.fillStyle = on ? col : 'rgba(20,8,50,.6)'; g.beginPath(); g.arc(x, 880, r, 0, 7); g.fill();
      g.lineWidth = 8; g.strokeStyle = col; g.stroke();
      text(lab, x, 884, 110, '#fff', '#1a0b3d', 8);
      text(lane === 'air' ? '上' : '下', x, 1035, 34, '#fff', '#1a0b3d', 5); g.restore();
    }
  }
  const portrait = () => PHONE && innerHeight > innerWidth;
  // 竖屏提示：铺满整个屏幕的网页层（画在 16:9 画布里竖屏时太小）
  const rot = document.createElement('div');
  rot.innerHTML = '<div style="width:70px;height:120px;border:7px solid #fff;border-radius:14px;margin:0 auto 34px;animation:rt 1.6s ease-in-out infinite"></div>'
    + '<div style="font:900 30px Round,sans-serif;color:#fff;text-shadow:0 0 6px #ff3fa8">请把手机横过来玩</div>'
    + '<div style="font:700 17px Round,sans-serif;color:#cfc6ff;margin-top:14px">（记得关掉手机的方向锁定）</div>';
  rot.style.cssText = 'position:fixed;inset:0;background:#120a35;display:none;flex-direction:column;align-items:center;justify-content:center;text-align:center;z-index:10';
  const kf = document.createElement('style'); kf.textContent = '@keyframes rt{0%,30%{transform:rotate(0)}60%,100%{transform:rotate(-90deg)}}';
  document.head.appendChild(kf); document.body.appendChild(rot);
  function rotateHint(on) { rot.style.display = on ? 'flex' : 'none'; }
  function titleScreen(tt) {
    window.drawFrame(0.4);
    g.setTransform(1, 0, 0, 1, 0, 0); g.fillStyle = 'rgba(10,5,30,.72)'; g.fillRect(0, 0, W, H);
    text('加载中…', W / 2, H / 2, 72, '#fff', '#3a0636', 10); return;
    text('终末地 × 喵斯快跑　第 2 集', W / 2, 300, 80, '#fff', '#3a0636', 10);
    text('汤汤 & 陈千语 vs 聂菲斯', W / 2, 400, 56, '#ffd84d', '#3a0636', 8);
    const p = 1 + 0.05 * Math.sin(tt * 5);
    g.save(); g.translate(W / 2, 600); g.scale(p, p); text(TOUCH ? '点击屏幕开始' : '按任意键或点击屏幕', 0, 0, 72, '#ff5fc8', '#fff', 10); g.restore();
    if (TOUCH) {
      text('左手按左半屏 ＝ 上（空中）　　右手按右半屏 ＝ 下（地面）', W / 2, 760, 44, '#fff', '#3a0636', 6);
      text('连打时狂点　　右上角暂停　　选人界面可开无敌模式', W / 2, 840, 36, '#cfc6ff', '#3a0636', 5);
    } else {
      text(`左手 ${kname('air')} ＝ 打上面　　右手 ${kname('ground')} ＝ 打下面`, W / 2, 740, 52, '#fff', '#3a0636', 7);
      text(`（也可以用 ${keysText('air')} / ${keysText('ground')}）　　连打时随便狂按`, W / 2, 800, 30, '#cfc6ff', '#3a0636', 5);
      text('Esc / P 暂停　　R 重开　　G 无敌模式　　选人界面按 C 改键　　判定偏了可在网址后加 &offset=毫秒', W / 2, 860, 32, '#cfc6ff', '#3a0636', 5);
    }
  }
  function loadBar() {   // 选人画面底部：后台还在下载时显示进度
    if (ASSETS_OK) return;
    const p = assetProg();
    g.save(); g.fillStyle = 'rgba(10,5,30,.75)'; g.fillRect(0, 0, W, 10); g.fillStyle = '#ffe14d'; g.fillRect(0, 0, W * p, 10);
    if (pendingStart) { g.fillStyle = 'rgba(10,5,30,.55)'; g.fillRect(0, 0, W, H);
      text(`加载中 ${Math.round(p * 100)}%　马上开始`, W / 2, 540, 64, '#fff', '#ff3fa8', 9); }
    else text(`资源下载中 ${Math.round(p * 100)}%`, 1700, 960, 30, '#ffe14d', '#1a0b3d', 5);
    g.restore();
  }
  // ---------- 选曲画面（照喵斯：中间大封面 + 背后转唱片，左右是相邻曲目；下方三档难度徽章；底部紫条 + 开始） ----------
  const COV = { x: 960, y: 390, s: 450 }, SIDE = 560;
  const SONG_GO = [1500, 990, 420, 90], SET_BTN = [24, 1000, 300, 70], PRAC_BTN = [24, 905, 300, 70];
  const DIFF_C = i => [960 + (i - 1) * 230, 858];
  let carO = 0, bgPrev = null, bgSw = 0, songsT0 = 0;
  const wrapD = d => ((d % 3) + 4.5) % 3 - 1.5;   // 3 首循环，偏移折到 [-1.5, 1.5)
  function moveSong(dir) {
    songIdx = (songIdx + dir + SONGS.length) % SONGS.length; carO += dir;
    bgPrev = SONGS[(songIdx - dir + SONGS.length) % SONGS.length].bg; bgSw = performance.now();
    play(SFX.whoosh, AC.currentTime, SWING);
  }
  // ---------- 新手教程（简单 / 普通）：开局标出 F / J，特殊音符第一次出现时说明一次 ----------
  let TUT = { seen: {} };
  function kname(l) { return TOUCH ? (l === 'air' ? '左边' : '右边') : (BIND[l][0] || (l === 'air' ? 'ArrowUp' : 'ArrowDown')).replace(/^Key|^Digit/, '').replace('ArrowUp', '↑').replace('ArrowDown', '↓'); }
  function keycap(x, y, l, s = 1, glow = 0) {
    const k = kname(l), w = (TOUCH ? 120 : 86) * s, h = 86 * s;
    g.save(); g.translate(x, y);
    if (glow) { g.shadowColor = '#ffe14d'; g.shadowBlur = 30 * glow; }
    g.fillStyle = '#fff'; g.strokeStyle = '#3a0a7a'; g.lineWidth = 7 * s;
    g.beginPath(); g.roundRect(-w / 2, -h / 2, w, h, 16 * s); g.fill(); g.stroke(); g.restore();
    text(k, x, y + 3 * s, (TOUCH ? 40 : 58) * s, '#3a0a7a', '#fff', 0);
  }
  function tutorial(t) {
    const tapsHit = C.notes.reduce((a, n) => a + (n.kind === 'tap' && (n.result === 'perfect' || n.result === 'great') ? 1 : 0), 0);
    const intro = t < C.scenes[1].t1 + 4 && tapsHit < 10;
    if (intro) {
      // 底部常驻提示 + 判定圈左边的键帽
      const p = 0.5 + 0.5 * Math.sin(t * 6);
      const BY = 830, KW = TOUCH ? 100 : 0;   // 放在地面上、血条上方
      g.fillStyle = 'rgba(20,8,50,0.72)'; g.beginPath(); g.roundRect(W / 2 - 520 - KW, BY - 55, 1040 + 2 * KW, 110, 30); g.fill();
      keycap(W / 2 - 400 - KW / 2, BY, 'air', 0.8); text('打上面的怪', W / 2 - 215, BY + 2, 44, '#fff', '#3a0a7a', 6);
      keycap(W / 2 + 120 - KW / 2, BY, 'ground', 0.8); text('打下面的怪', W / 2 + 305 + KW / 2, BY + 2, 44, '#fff', '#3a0a7a', 6);
      // 前几个怪头顶标出要按的键，最近的那个键帽发光
      let first = true;
      for (const n of C.notes) {
        if (n.t < t - 0.05 || n.result || !(n.kind === 'tap' || n.kind === 'hold')) continue;
        if (n.t > t + 2.2) break;
        const x = window.noteX(n, t); if (x > W + 60) continue;
        if (n.double) { keycap(x - 55, LANE.air - 120, 'air', 0.7, first ? p : 0); keycap(x + 55, LANE.air - 120, 'ground', 0.7, first ? p : 0); }
        else keycap(x, LANE[n.lane] - 120, n.lane, 0.8, first ? p : 0);
        first = false;
      }
    }
    // 特殊音符第一次出现：提前 2 秒弹说明，到它结束为止
    const TIPS = [
      [n => n.kind === 'spike', () => ['地刺打不掉！', `按 ${kname('air')} 跳过去`]],
      [n => n.kind === 'hold', n => ['长条音符', `按住 ${kname(n.lane)} 不放，到尾巴再松开`]],
      [n => n.kind === 'mash', () => ['连打！', `狂按 ${kname('air')} 或 ${kname('ground')}`]],
      [n => n.kind === 'dodge' && n.parry, n => ['红色预警', `看准时机按 ${kname(n.lane)} 把爪子打掉`]],
      [n => n.kind === 'tap' && n.double, () => ['上下两个一起来', `${kname('air')} 和 ${kname('ground')} 一起按`]],
    ];
    for (const [i, [is, say]] of TIPS.entries()) {
      const n = TUT.seen[i] ?? (TUT.seen[i] = C.notes.find(is) || null);
      if (!n || t < n.t - 2.2 || t > (n.t2 || n.t) + 0.3) continue;
      const [a, b] = say(n), q = Math.min(1, (t - n.t + 2.2) / 0.2);
      g.save(); g.globalAlpha = q;
      g.fillStyle = 'rgba(20,8,50,0.8)'; g.beginPath(); g.roundRect(W / 2 - 430, 150, 860, 150, 30); g.fill();
      text(a, W / 2, 200, 46, '#ffe14d', '#3a0a7a', 6); text(b, W / 2, 262, 40, '#fff', '#3a0a7a', 6);
      g.restore(); break;
    }
  }
  function setDiff(i) { if (i === diffIdx) return; diffIdx = i; play(SFX.pick, AC.currentTime, SFXB); }
  function coverImg(img, x, y, w, h, fx = 0.5, fy = 0.5) {   // 按比例裁满（object-fit: cover）
    if (!img) return; const r = Math.max(w / img.width, h / img.height), sw = w / r, sh = h / r;
    g.drawImage(img, (img.width - sw) * fx, (img.height - sh) * fy, sw, sh, x, y, w, h);
  }
  function beatPulse() {
    if (!pvBeat || pvBeat.i !== songIdx) return 0;
    const b = (AC.currentTime - pvBeat.t0) * pvBeat.bpm / 60; return Math.max(0, 1 - (b % 1) / 0.3);
  }
  function drawCover(S, cx, cy, sc, on, tt) {
    const s2 = COV.s * sc, h = s2 / 2;
    g.save(); g.translate(cx, cy); g.rotate(on ? -0.05 : -0.03);
    if (on) {   // 唱片：从封面右侧探出来，按 BPM 转
      const ang = pvBeat && pvBeat.i === songIdx ? (AC.currentTime - pvBeat.t0) * S.bpm / 60 * 0.9 : tt * 0.6;
      g.save(); g.translate(h * 0.62, 0); g.rotate(ang);
      g.fillStyle = '#111'; g.beginPath(); g.arc(0, 0, h * 0.95, 0, 7); g.fill();
      g.strokeStyle = 'rgba(255,255,255,.08)'; g.lineWidth = 2;
      for (let r = h * 0.4; r < h * 0.92; r += 10) { g.beginPath(); g.arc(0, 0, r, 0, 7); g.stroke(); }
      g.strokeStyle = 'rgba(255,255,255,.25)'; g.lineWidth = 6; g.beginPath(); g.arc(0, 0, h * 0.7, -0.6, 0.2); g.stroke();
      g.fillStyle = '#ff3fa8'; g.beginPath(); g.arc(0, 0, h * 0.3, 0, 7); g.fill();
      g.fillStyle = '#ffe14d'; g.beginPath(); g.arc(0, 0, h * 0.3, 0, 1.2); g.lineTo(0, 0); g.fill();
      g.fillStyle = '#111'; g.beginPath(); g.arc(0, 0, h * 0.05, 0, 7); g.fill();
      g.restore();
    }
    // 卡片：投影 + 白边 + 场景 + 角色
    g.fillStyle = 'rgba(0,0,0,.45)'; g.fillRect(-h + 14, -h + 18, s2, s2);
    g.fillStyle = '#fff'; g.fillRect(-h - 10, -h - 10, s2 + 20, s2 + 20);
    g.save(); g.beginPath(); g.rect(-h, -h, s2, s2); g.clip();
    coverImg(IMG[S.bg], -h, -h, s2, s2, 0.5, 0.35);
    const gr = g.createLinearGradient(0, -h, 0, h); gr.addColorStop(0.45, 'rgba(30,8,60,0)'); gr.addColorStop(1, 'rgba(30,8,60,.85)');
    g.fillStyle = gr; g.fillRect(-h, -h, s2, s2);
    S.who.forEach((w, k) => { const im = IMG['still_' + w]; if (!im) return;
      const ch = s2 * (S.who.length > 1 ? 0.95 : 1.08), cw = im.width * ch / im.height;
      const px = S.who.length > 1 ? (k ? h * 0.42 : -h * 0.42) : h * 0.12;
      g.drawImage(im, px - cw / 2, h - ch + s2 * 0.1, cw, ch); });
    text(S.title, -h + 22, h - 26, Math.min(46 * sc, s2 * 1.6 / S.title.length), '#fff', '#3a0636', 7 * sc, 'left');
    g.restore();
    // 角标：剧情原版 / 新曲
    g.save(); g.translate(h - 6, -h + 6); g.rotate(0.12);
    poly([[-150 * sc, -26 * sc], [30 * sc, -26 * sc], [20 * sc, 26 * sc], [-160 * sc, 26 * sc]], S.tag === '剧情原版' ? '#ff3fa8' : '#2bdcff');
    text(S.tag, -65 * sc, 11 * sc, 30 * sc, '#fff', '#3a0636', 4 * sc); g.restore();
    if (!on) { g.fillStyle = 'rgba(18,8,45,.45)'; g.fillRect(-h - 10, -h - 10, s2 + 20, s2 + 20); }
    g.restore();
  }
  function songsScreen(tt) {
    g.setTransform(1, 0, 0, 1, 0, 0);
    const S = SONGS[songIdx], bp = beatPulse();
    // 背景：所选曲目的场景，缓慢平移；切歌时交叉淡化
    const pan = (k, a) => { g.save(); g.globalAlpha = a; coverImg(IMG[k], -60 + Math.sin(tt * 0.15) * 50, -40, W + 120, H + 80, 0.5, 0.4); g.restore(); };
    g.fillStyle = '#120a35'; g.fillRect(0, 0, W, H);
    const sw = clamp((performance.now() - bgSw) / 450, 0, 1);
    if (bgPrev && sw < 1) pan(bgPrev, 1);
    pan(S.bg, bgPrev ? sw : 1);
    const vg = g.createLinearGradient(0, 0, 0, H); vg.addColorStop(0, 'rgba(20,6,50,.55)'); vg.addColorStop(0.55, 'rgba(30,8,70,.5)'); vg.addColorStop(1, 'rgba(18,6,45,.92)');
    g.fillStyle = vg; g.fillRect(0, 0, W, H);
    g.save(); g.globalCompositeOperation = 'lighter';   // 踩拍子的粉色光晕
    const rg = g.createRadialGradient(COV.x, COV.y, 100, COV.x, COV.y, 900); rg.addColorStop(0, `rgba(255,60,170,${0.10 + 0.16 * bp})`); rg.addColorStop(1, 'rgba(255,60,170,0)');
    g.fillStyle = rg; g.fillRect(0, 0, W, H);
    for (let k = 0; k < 6; k++) { g.globalAlpha = 0.05; g.fillStyle = '#c9a8ff'; const x0 = -400 + k * 420 + (tt * 40) % 420;
      g.beginPath(); g.moveTo(x0, 0); g.lineTo(x0 + 160, 0); g.lineTo(x0 - 440, H); g.lineTo(x0 - 600, H); g.fill(); }
    g.restore();
    // 封面走马灯
    carO *= Math.pow(0.0008, 1 / 60 * Math.min(3, 1)); if (Math.abs(carO) < 0.002) carO = 0;
    const order = SONGS.map((_, i) => ({ i, d: wrapD(i - songIdx + carO) })).sort((a, b) => Math.abs(b.d) - Math.abs(a.d));
    for (const { i, d } of order) {
      if (Math.abs(d) > 1.45) continue;
      const on = i === songIdx && Math.abs(d) < 0.5, sc = 1 - 0.38 * Math.min(1, Math.abs(d));
      g.save(); g.globalAlpha = 1 - 0.35 * Math.min(1, Math.abs(d));
      drawCover(SONGS[i], COV.x + d * SIDE, COV.y + Math.abs(d) * 40 - (on ? bp * 6 : 0), sc * (on ? 1 + 0.015 * bp : 1), on, tt);
      g.restore();
    }
    const ab = 0.6 + 0.4 * Math.sin(tt * 6);
    g.save(); g.globalAlpha = ab; text('◀', COV.x - SIDE - 210, COV.y + 40, 80, '#7fd8ff', '#1a0b3d', 7); text('▶', COV.x + SIDE + 210, COV.y + 40, 80, '#7fd8ff', '#1a0b3d', 7); g.restore();
    // 顶部：斜切标题 + 曲目序号
    poly([[0, 0], [700, 0], [650, 120], [0, 120]], '#ff3fa8'); poly([[0, 0], [680, 0], [635, 104], [0, 104]], '#ff6fc0');
    text('选择曲目', 50, 54, 72, '#fff', '#7a0040', 10, 'left'); text('SONG SELECT', 420, 58, 34, '#ffe0f2', '#7a0040', 5, 'left');
    poly([[1380, 0], [W, 0], [W, 120], [1450, 120]], '#1d6f8a'); poly([[1400, 0], [W, 0], [W, 100], [1460, 100]], '#2bb3c9');
    text(`${songIdx + 1} / ${SONGS.length}`, 1560, 50, 52, '#fff', '#0b3b49', 7, 'left');
    text(GOD ? '无敌模式 开' : '', 1890, 160, 30, '#ffe14d', '#1a0b3d', 5, 'right');
    // 曲名 + 信息
    text(S.title, W / 2, 700, 62, '#fff', '#3a0636', 10);
    text(`${S.bpm} BPM　·　${S.len}　·　陈千语 vs 聂菲斯 → 化龙 → 汤汤接力`, W / 2, 748, 30, '#e6d6ff', '#3a0636', 5);
    // 难度徽章
    DIFFS.forEach((D, i) => {
      const [x, y] = DIFF_C(i), on = i === diffIdx, r = on ? 62 + 4 * bp : 50;
      g.save(); g.translate(x, y); if (on) g.rotate(Math.sin(tt * 3) * 0.04);
      g.globalAlpha = on ? 1 : 0.7;
      if (on) { g.fillStyle = 'rgba(255,255,255,.95)'; star(0, 0, r * 1.45, '#fff'); }
      star(0, 0, r * 1.3, on ? D.col : 'rgba(40,20,90,.95)');
      g.lineWidth = 5; g.strokeStyle = D.col; g.beginPath(); g.arc(0, 0, r * 0.72, 0, 7); g.stroke();
      text(String(S.lv[i]), 0, 2, on ? 64 : 48, '#fff', on ? '#3a0636' : '#1a0b3d', 8);
      text(D.name, 0, r * 1.3 + 22, on ? 34 : 28, on ? '#ffe14d' : '#cfc6ff', '#1a0b3d', 5);
      g.restore();
    });
    // 底部紫条：音量设置 / 操作说明 / 开始
    g.fillStyle = '#7a1fff'; g.fillRect(0, 990, W, 90);
    { const [x, y, w, h] = SET_BTN; g.save(); g.fillStyle = 'rgba(20,6,60,.6)'; g.beginPath(); g.roundRect(x, y, w, h, 35); g.fill(); g.restore();
      text(TOUCH ? '设置' : '设置（V）', x + w / 2, y + h / 2, 32, '#fff', '#3a0a7a', 4); }
    { const [x, y, w, h] = PRAC_BTN; g.save(); g.fillStyle = 'rgba(20,6,60,.6)'; g.strokeStyle = '#ffe14d'; g.lineWidth = 3; g.beginPath(); g.roundRect(x, y, w, h, 35); g.fill(); g.stroke(); g.restore();
      text(TOUCH ? '练习场' : '练习场（P）', x + w / 2, y + h / 2, 32, '#ffe14d', '#3a0a7a', 4); }
    text(TOUCH ? '点两边封面换歌　点星星选难度' : '← / → 选歌　　↑ / ↓ 难度　　' + DIFFS[diffIdx].desc, 900, 1035, 28, '#e6d6ff', '#3a0a7a', 4);
    const pulse = 1 + 0.05 * Math.sin(tt * 5);
    g.save(); g.translate(1700, 1035); g.scale(pulse, pulse);
    poly([[-200, -60], [200, -60], [180, 50], [-220, 50]], '#ffe14d'); text('开始', 0, -5, 70, '#7a1fff', '#fff', 8); g.restore();
  }
  const VOL_ROWS = [['bgm', '背景音乐 BGM', 1.5], ['sfx', '打击音效', 1.5], ['vox', '角色台词', 1.5], ['dim', '背景变暗', 0.8], ['speed', '音符速度', 1.6]];
  const VOL_BAR = i => [700, 260 + i * 118, 760, 70], VOL_DONE = [760, 870, 400, 110];
  let volRow = 0, volBack = 'songs';
  function openSettings(from) { volBack = from; volRow = 0; phase = 'settings'; }
  function setVol(k, v) {
    const mx = VOL_ROWS.find(r => r[0] === k)[2];
    VOL[k] = Math.round(clamp(v, k === 'speed' ? 0.5 : 0, mx) * 20) / 20; applyVol();
    if (k === 'sfx' || k === 'vox') play(k === 'sfx' ? SFX.hit_chen_ground : TEASE.tang_wa, AC.currentTime, k === 'sfx' ? SFXB : VOX);
  }
  function settingsScreen() {
    dim(0.85);
    text('设置', W / 2, 170, 90, '#fff', '#ff3fa8', 10);
    VOL_ROWS.forEach(([k, name, mx], i) => {
      const [x, y, w, h] = VOL_BAR(i), on = i === volRow;
      text(name, x - 60, y + 35, 46, on ? '#ffe14d' : '#fff', '#1a0b3d', 6, 'right');
      g.save(); g.fillStyle = 'rgba(40,20,90,.9)'; g.beginPath(); g.roundRect(x, y + 20, w, 30, 15); g.fill();
      g.fillStyle = on ? '#ff3fa8' : '#8a5cff'; g.beginPath(); g.roundRect(x, y + 20, w * VOL[k] / mx, 30, 15); g.fill();
      if (k !== 'dim' && k !== 'speed') { g.fillStyle = '#fff'; g.fillRect(x + w / mx - 2, y + 10, 4, 50); }   // 100% 刻度
      if (on) { g.lineWidth = 4; g.strokeStyle = '#fff'; g.beginPath(); g.roundRect(x - 8, y + 12, w + 16, 46, 20); g.stroke(); }
      g.restore();
      text(k === 'speed' ? VOL[k].toFixed(2).replace(/0$/, '') + '×' : Math.round(VOL[k] * 100) + '%', x + w + 120, y + 35, 46, '#fff', '#1a0b3d', 6);
    });
    button(VOL_DONE, '完成', '#ff3fa8');
    text(TOUCH ? '点音量条调节' : '↑ / ↓ 选择　　← / → 调节　　Enter / Esc 返回', W / 2, 1040, 34, '#cfc6ff', '#1a0b3d', 5);
  }
  function keysBtn() {
    const [x, y, w, h] = KB_BTN;
    g.save(); g.fillStyle = 'rgba(10,5,40,.55)'; g.beginPath(); g.roundRect(x, y, w, h, 35); g.fill();
    g.lineWidth = 4; g.strokeStyle = '#7f6fd8'; g.stroke(); g.restore();
    text('按键设置（C）', x + w / 2, y + h / 2, 32, '#fff', '#1a0b3d', 4);
  }
  function godBtn() {
    const [x, y, w, h] = GOD_BTN;
    g.save(); g.fillStyle = GOD ? '#ffe14d' : 'rgba(10,5,40,.55)'; g.beginPath(); g.roundRect(x, y, w, h, 35); g.fill();
    g.lineWidth = 4; g.strokeStyle = GOD ? '#fff' : '#7f6fd8'; g.stroke();
    g.fillStyle = GOD ? '#7a1fff' : '#cfc6ff'; g.beginPath(); g.arc(GOD ? x + w - 35 : x + 35, y + h / 2, 24, 0, 7); g.fill();
    text(GOD ? '无敌模式 开' : '无敌模式 关', GOD ? x + w / 2 - 22 : x + w / 2 + 22, y + h / 2, 32, GOD ? '#7a1fff' : '#fff', GOD ? '#fff' : '#1a0b3d', 4);
    g.restore();
  }
  function selectHint(c) {
    g.save(); g.globalAlpha = clamp((c - 1) / 0.5, 0, 1) * (0.75 + 0.25 * Math.sin(c * 4));
    text(TOUCH ? '点 ◀ ▶ 切换角色　　点 ENTER 开始' : '← / → 切换角色　　Enter 开始　　Esc 返回选曲', 1000, 1035, 34, '#fff', '#3a0a7a', 5); g.restore();
    const S = window.__sel; if (S && S.goT == null && orderReady()) { const nm = S.cur === 'tang' ? '汤汤' : '陈千语', pt = S.cur === 'tang' ? '陈千语' : '汤汤';
      g.save(); g.globalAlpha = clamp((c - 0.6) / 0.4, 0, 1); text(`${nm} 先上场 · ${pt} 后半场接力`, 1500, 905, 40, '#ffe14d', '#3a0a7a', 7); g.restore(); }
  }
  // 全屏按钮（12-17）：只在触屏、浏览器支持、还没全屏时出现。iPhone 的 Safari 不支持网页全屏，按钮不显示
  const FS_OK = () => { const d = document, el = d.documentElement;
    return TOUCH && !d.fullscreenElement && !d.webkitFullscreenElement && !!(el.requestFullscreen || el.webkitRequestFullscreen); };
  const fsPos = () => phase === 'songs' ? { x: W - 80, y: 190 } : phase === 'game' && ['run', 'boss1', 'boss2'].includes(sceneAt(now()).id) ? { x: PB.x - 120, y: PB.y } : null;
  function fsBtn() {
    const p = fsPos(); if (!p || !FS_OK()) return;
    const { x, y } = p, r = 44, a = 15, b = 7;
    g.save(); g.globalAlpha = 0.85; g.fillStyle = 'rgba(20,8,50,.55)'; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill();
    g.lineWidth = 5; g.strokeStyle = '#fff'; g.stroke();
    g.lineWidth = 6; g.lineCap = 'round'; g.beginPath();
    for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {   // 四个角的折线
      g.moveTo(x + sx * a, y + sy * (a - b)); g.lineTo(x + sx * a, y + sy * a); g.lineTo(x + sx * (a - b), y + sy * a); }
    g.stroke(); g.restore();
  }
  function pauseBtn() {
    g.save(); g.globalAlpha = 0.85; g.fillStyle = 'rgba(20,8,50,.55)'; g.beginPath(); g.arc(PB.x, PB.y, PB.r, 0, 7); g.fill();
    g.lineWidth = 5; g.strokeStyle = '#fff'; g.stroke(); g.fillStyle = '#fff';
    g.fillRect(PB.x - 16, PB.y - 20, 11, 40); g.fillRect(PB.x + 5, PB.y - 20, 11, 40); g.restore();
  }
  function dim(a) { g.fillStyle = `rgba(12,5,35,${a})`; g.fillRect(0, 0, W, H); }
  function button([x, y, w, h], label, col) {
    g.save(); g.fillStyle = col; g.beginPath(); g.moveTo(x + 30, y); g.lineTo(x + w, y); g.lineTo(x + w - 30, y + h); g.lineTo(x, y + h); g.closePath(); g.fill();
    text(label, x + w / 2, y + h / 2, 54, '#fff', '#2a0a3a', 8); g.restore();
  }
  function pauseMenu() {
    dim(0.62);
    text('暂停', W / 2, 380, 130, '#fff', '#ff3fa8', 14);
    button(BTN_RESUME, TOUCH ? '继续' : '继续（Esc）', '#ff3fa8'); button(BTN_RETRY, TOUCH ? '重新开始' : '重新开始（R）', '#5a3cc8');
    button(BTN_SONGS, TOUCH ? '返回选曲' : '返回选曲（Q）', '#3a8ac8'); button(BTN_VOL, TOUCH ? '设置' : '设置（V）', '#4a4a8a');
    text(GOD ? '无敌模式：开（G 切换）' : '无敌模式：关（G 切换）', W / 2, 1020, 34, GOD ? '#ffe14d' : '#cfc6ff', '#1a0b3d', 5);
  }
  function countdown() {
    const e = (performance.now() - cdT0) / 1000, n = 3 - Math.floor(e / 0.6);
    dim(0.35 * (1 - e / 1.8));
    if (n >= 1) { const q = (e % 0.6) / 0.6; g.save(); g.translate(W / 2, 520); g.scale(1.6 - 0.6 * ease(q * 3), 1.6 - 0.6 * ease(q * 3)); g.globalAlpha = 1 - Math.max(0, q - 0.7) / 0.3;
      text(String(n), 0, 0, 260, '#ffd84d', '#ff3fa8', 24); g.restore(); }
    if (e >= 1.8) { phase = 'game'; AC.resume(); }
  }
  function failScreen() {
    const e = (performance.now() - failT) / 1000;
    // 画面褪色变暗
    g.save(); g.filter = `grayscale(${Math.min(1, e / 0.6)}) brightness(${1 - 0.45 * Math.min(1, e / 0.6)})`; g.drawImage(cv, 0, 0); g.restore();
    const q = ease((e - 0.4) / 0.4);
    if (q > 0) {
      g.save(); g.globalAlpha = q; poly([[0, 360], [W, 300], [W, 560], [0, 620]], 'rgba(40,0,30,.8)'); g.restore();
      [...'FAILED'].forEach((ch, i) => { const p = ease((e - 0.5 - i * 0.07) / 0.2); if (p <= 0) return;
        g.save(); g.translate(W / 2 - 375 + i * 150, 470 - (1 - p) * 80); g.rotate((i % 2 ? 1 : -1) * 0.06); g.scale(p, p);
        text(ch, 0, 0, 190, '#9aa0b8', '#2a0a3a', 18); g.restore(); });
      const nm = failWho === 'chen' ? '陈千语' : '汤汤';
      g.save(); g.globalAlpha = ease((e - 1.0) / 0.4);
      text(`${nm} 倒下了……`, W / 2, 700, 56, '#fff', '#2a0a3a', 8);
      text(`得分 ${Math.round(failSt.score)}　　最大连击 ${failSt.maxCombo}　　进度 ${Math.round(frozenT / C.dur * 100)}%`, W / 2, 790, 40, '#ffd84d', '#2a0a3a', 6);
      g.restore(); g.save(); g.globalAlpha = ease((e - 1.5) / 0.3);
      button(FAIL_RETRY, TOUCH ? '重新开始' : '重新开始（R）', '#ff3fa8'); button(FAIL_SONGS, TOUCH ? '返回选曲' : '返回选曲（Esc）', '#3a8ac8');
      g.restore();
    }
  }

  // ---------- 内存：动画分组按进度加载、用完释放（全部常驻要 2.7 GB，手机会被杀掉） ----------
  const scn = id => C.scenes.find(s => s.id === id);
  let WIN = {};
  const KEYS_OF = g => (window.ANIMS_ALL || []).filter(k => window.ANIM_GROUP(k) === g);
  // [开始加载, 释放] 的游戏时间
  function buildWin() {
    const cs = C.scenes.filter(s => s.id === 'cutscene');
    WIN = { select: [-1e9, SEL_T1 + 0.5], boss1: [SEL_T1 + 0.6, cs[0].t1 + 0.5], boss2: [cs[0].t0 - 20, cs[1].t0 + 0.3],
            base: [-1e9, cs[1].t0 + 0.3], victory: [cs[1].t0 + 0.3, 1e9] };
  }
  const gs = {};
  function memSched(t) {
    for (const [grp, [a, b]] of Object.entries(WIN)) {
      if (t >= a && t < b && !gs[grp]) { gs[grp] = 'loading'; window.loadAnims(KEYS_OF(grp), true).then(() => { if (gs[grp] === 'loading') gs[grp] = 'loaded'; }); }
      if (t >= b && gs[grp] !== 'dropped') { gs[grp] = 'dropped'; window.dropAnims(KEYS_OF(grp)); }
    }
  }

  // ---------- 主循环 ----------
  let fpsN = 0, fpsT = 0; window.__fps = 0;
  function loop(ts) {
    fpsN++; if (ts - fpsT > 1000) { window.__fps = fpsN; fpsN = 0; fpsT = ts; }
    const pr = portrait(); rotateHint(pr);
    if (pr) { if (phase === 'game') pauseGame(); requestAnimationFrame(loop); return; }
    if (phase === 'title') { begin(); titleScreen(ts / 1000); }   // 12-17：不要开头的“按任意键”界面，加载好直接进选歌
    else if (phase === 'songs') { songsScreen(ts / 1000); songPreview(); fsBtn(); }
    else if (phase === 'select') { const c = selClock(); window.__sel.clock = c; window.drawFrame(1.0); g.setTransform(1, 0, 0, 1, 0, 0); selectHint(c); godBtn(); if (!TOUCH) keysBtn(); loadBar(); }
    else if (phase === 'settings') {
      if (volBack === 'paused') window.drawFrame(frozenT); else songsScreen(ts / 1000);
      g.setTransform(1, 0, 0, 1, 0, 0); settingsScreen(); }
    else if (phase === 'keys') { window.drawFrame(1.0); g.setTransform(1, 0, 0, 1, 0, 0); keysScreen(); }
    else if (phase === 'wait') { titleScreen(ts / 1000); loadBar(); }
    else if (phase === 'game') {
      const t = Math.min(now(), C.dur);
      update(t); memSched(t); window.drawFrame(Math.max(0, t)); syncVideos(t);
      g.setTransform(1, 0, 0, 1, 0, 0);
      const sc = sceneAt(t);
      if (['run', 'boss1', 'boss2'].includes(sc.id)) {
        pauseBtn(); fsBtn(); if (TOUCH) vButtons();
        if (PRACTICE) practiceHud(t); else if (diffIdx < 2) tutorial(t);
        const st = stateAt(t); comboVoices(t, st.combo);
        if (!AUTOPLAY && !GOD && !PRACTICE && (st.hp.chen <= 0 || st.hp.tang <= 0)) fail(t, st);
        if (GOD) text('无敌模式', 120, 178, 28, '#ffe14d', '#1a0b3d', 5);
      }
      if (endReady() && !TOUCH) text('R 重新开始　　Esc 继续（返回选曲）', W / 2, 1000, 32, '#fff', '#7a0040', 5);
    } else if (phase === 'paused' || phase === 'countdown') {
      window.drawFrame(frozenT); g.setTransform(1, 0, 0, 1, 0, 0);
      phase === 'paused' ? pauseMenu() : countdown();
    } else if (phase === 'failed') { window.drawFrame(frozenT); g.setTransform(1, 0, 0, 1, 0, 0); failScreen(); }
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);
})();
