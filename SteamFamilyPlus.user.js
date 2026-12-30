// ==UserScript==
// @name         Steam 家庭库标记 Plus（独立优化版）
// @namespace    local.steam.family.plus
// @version      2.5.0
// @description  Steam 家庭库存同步、共享标记、贡献统计、库存搜索及其乐标记。独立缓存，无外部脚本依赖。
// @author       Cliencer Goge（原版） / OpenAI（改写）
// @license      GPL-3.0-only
// @match        https://store.steampowered.com/*
// @match        https://keylol.com/*
// @match        https://steamdb.keylol.com/tooltip*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_addValueChangeListener
// @grant        GM_registerMenuCommand
// @grant        GM_xmlhttpRequest
// @connect      api.steampowered.com
// @run-at       document-idle
// ==/UserScript==
// 基于 Cliencer Goge 的 Steam 家庭库已有游戏标记 1.32（Greasy Fork 491817）重写。
// 修改：2026-12-30。GPLv3 https://www.gnu.org/licenses/gpl-3.0.html ，不提供担保。
(() => {
  'use strict';
  const store = location.hostname === 'store.steampowered.com';
  const tooltip = location.hostname === 'steamdb.keylol.com';
  if (store && window.top !== window.self) return;
  const activeKey = 'sfl:forum';
  const validID = id => typeof id === 'string' && /^\d{17}$/.test(id);
  const validApp = id => /^[1-9]\d{0,9}$/.test(String(id)) && Number(id) <= 4294967295;
  const text = x => typeof x === 'string' ? x.trim() : '';
  const date = ms => ms ? new Date(ms).toLocaleString('zh-CN', {hour12:false}) : '无记录';
  function session(doc = document) {
    const el = doc.getElementById('application_config') || doc.querySelector('[data-store_user_config]');
    function read(key) {
      try { return JSON.parse(el?.getAttribute('data-' + key) || '{}') || {}; } catch { return {}; }
    }
    const cfg = read('store_user_config'), user = read('userinfo');
    return {id:user.steamid || cfg.steamid,country:cfg.country_code || user.country_code || read('config').COUNTRY};
  }
  function node(tag, label, cls) {
    const n = document.createElement(tag);
    if (label != null) n.textContent = label;
    if (cls) n.className = cls;
    return n;
  }
  function button(label, fn) {
    const b = node('button', label); b.type = 'button'; b.onclick = fn; return b;
  }
  const empty = () => ({games:{}, members:{}, time:0, name:'', group:''});
  let uid = '', key = '', data = empty(), busy = false, message = '', render = () => {};
  const load = () => {
    const v = GM_getValue(key, null);
    return v?.uid === uid && v.games && v.members && Number.isFinite(v.time) ? v : empty();
  };
  const auto = () => GM_getValue(key + ':auto', true);
  const fresh = v => Date.now() - v.time < 86400000 && Object.values(v.games)[0]?.excluded !== undefined;
  let aliases = {};
  function memberName(id) {
    const nick = text(data.members[id]);
    return text(aliases[id]) || (nick && nick !== id ? nick : id === uid ? '我' : `成员 · ${id.slice(-4)}`);
  }
  const ownerNames = game => game.owners.map(memberName).join('、');
  function editAlias(id) {
    const value = window.prompt(`为 ${memberName(id)} 设置本地备注（账号尾号 ${id.slice(-4)}）\n仅在本机商店显示，留空恢复 Steam 昵称。`, aliases[id] || '');
    if (value === null) return;
    const next = {...GM_getValue(key+':aliases',{})};
    if (value.trim()) next[id] = Array.from(value.trim()).slice(0,40).join('');
    else delete next[id];
    GM_setValue(key+':aliases',next); aliases = next; refresh();
  }
  // Steam 商店同源只读接口。字段见 SteamDatabase/Protobufs webui/service_familygroups.proto。
  function varint(value) {
    const out = []; let v = BigInt(value);
    while (v >= 128n) { out.push(128 + Number(v & 127n)); v >>= 7n; }
    out.push(Number(v)); return out;
  }
  function decode(bytes) {
    if (!(bytes instanceof Uint8Array)) throw Error('缺少消息');
    const fields = Object.create(null), view = new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
    let pos = 0;
    function integer() {
      let value = 0n;
      for (let i=0;i<10 && pos<bytes.length;i++) {
        const b = bytes[pos++]; value |= BigInt(b & 127) << BigInt(7*i);
        if (b < 128) return value;
      }
      throw Error('整数截断');
    }
    while (pos < bytes.length) {
      const tag = Number(integer()), field = tag >>> 3;
      if (!field || tag > 0xffffffff) throw Error('字段无效');
      let v;
      switch (tag & 7) {
        case 0: v = integer(); break;
        case 1: v = String(view.getBigUint64(pos,true)); pos += 8; break;
        case 2: {
          const len = Number(integer());
          if (len > bytes.length-pos) throw Error('消息截断');
          v = bytes.subarray(pos,pos+len); pos += len; break;
        }
        case 5: v = view.getUint32(pos,true); pos += 4; break;
        default: throw Error('字段类型异常');
      }
      (fields[field] ||= []).push(v);
    }
    return fields;
  }
  const stringField = value => value instanceof Uint8Array ? new TextDecoder().decode(value).trim() : '';
  async function um(method, request, label, timeout = 20000) {
    const controller = new AbortController(), timer = setTimeout(()=>controller.abort(),timeout);
    const input = encodeURIComponent(btoa(String.fromCharCode(...request)));
    try {
      const res = await fetch(`https://store.steampowered.com/um/${method}?input_protobuf_encoded=${input}`,{
        mode:'same-origin',credentials:'same-origin',cache:'no-store',redirect:'error',signal:controller.signal
      });
      if (!res.ok) throw Error(`${label}：HTTP ${res.status}`);
      const result = res.headers.get('X-eresult');
      if (result !== '1') throw Error(`${label}：Steam EResult ${result || '缺失'}`);
      const raw = await res.arrayBuffer(), src = new Uint8Array(raw,0,raw.byteLength), bytes = new Uint8Array(src.length);
      for (let i=0;i<src.length;i++) bytes[i]=src[i];
      try { return decode(bytes); } catch { throw Error(`${label}：响应格式异常或不完整`); }
    } catch (e) {
      if (controller.signal.aborted) throw Error(`${label}：请求超时`);
      if (e?.message?.startsWith(label+'：')) throw e;
      throw Error(`${label}：无法连接 Steam 商店或请求被重定向`);
    } finally { clearTimeout(timer); }
  }
  async function download() {
    // 同时请求被排除的游戏，保留 Steam 给出的排除码，不推断具体原因。
    const lang = new TextEncoder().encode('schinese'); // language: field 5, wire type 2
    const [lib,meta] = await Promise.all([
      um('FamilyGroups/GetSharedLibraryApps',[9,0,0,0,0,0,0,0,0,16,1,24,1,42,lang.length,...lang,56,0],'共享库存'),
      um('FamilyGroups/GetFamilyGroupForUser',[8,...varint(uid),16,1],'家庭信息',8000).catch(()=>null)
    ]);
    if (lib[2]?.[0] !== uid) throw Error('共享库存：账号缺失或不一致，请重新加载页面');
    if (meta?.[2]?.[0] === 1n) throw Error('Steam 返回当前账号不在家庭组中');
    const games = {}, ids = new Set([uid]);
    for (const raw of lib[1] || []) {
      const app = decode(raw);
      const excluded = Number(app[10]?.[0] ?? 0);
      const id = Number(app[1]?.[0]), owners = [...new Set(app[2] || [])];
      if (!validApp(id) || (!owners.length && !excluded) || !owners.every(validID)) throw Error('共享库存：游戏或拥有者数据不完整');
      owners.forEach(o=>ids.add(o));
      const previous = data.games[id];
      const title = stringField(app[6]?.[0]) || previous?.name || `App ${id}`;
      const alt = previous?.alt || previous?.name;
      games[id] = {name:title, ...(alt && alt!==title ? {alt} : {}), excluded, owners, acquired:Number(app[11]?.[0] ?? 0)};
    }
    if (!Object.keys(games).length) throw Error('共享库存为空，未覆盖缓存');
    let name = 'Steam 家庭';
    if (meta?.[8]?.[0]) {
      const family = decode(meta[8][0]);
      name = stringField(family[1]?.[0]) || name;
      for (const m of family[2] || []) { const id = decode(m)[1]?.[0]; if (validID(id)) ids.add(id); }
    }
    const members = Object.fromEntries([...ids].map(id=>[id,data.members[id] || id]));
    try {
      const profiles = await um('Player/GetPlayerLinkDetails',[...ids].flatMap(id=>[8,...varint(id)]),'成员昵称',6000);
      for (const item of profiles[1] || []) {
        const pub = decode(item)[1]?.[0];
        if (!pub) continue;
        const profile = decode(pub);
        const id = profile[1]?.[0], nick = stringField(profile[10]?.[0]);
        if (ids.has(id) && nick) members[id] = nick;
      }
    } catch { /* 昵称不可用时保留原昵称或 SteamID，不阻断库存。 */ }
    return {uid,group:String(meta?.[1]?.[0] ?? ''),name,members,games,time:Date.now()};
  }
  async function scan(manual) {
    if (busy || !store || !uid) return;
    busy = true; message = '正在同步…'; launcher.textContent = '同步中…'; if (dialog.open) render();
    const started = Date.now(), accountKey = key;
    async function run() {
      if (key !== accountKey) return;
      data = load();
      if ((!manual && (fresh(data) || !auto() || GM_getValue(key+':retry',0)>Date.now())) || data.time > started) {
        message = ''; return;
      }
      const generation = GM_getValue(key+':generation',0);
      if (session().id !== uid) throw Error('账号已变化，请重新加载页面');
      const next = await download();
      if (session().id !== uid || generation !== GM_getValue(key+':generation',0)) throw Error('账号或缓存已变化，同步取消');
      if (load().time > started) { data = load(); message = ''; return; }
      GM_setValue(key,next); data = next;
      message = `同步完成 · ${Object.keys(next.games).length} 款`;
    }
    try {
      if (navigator.locks?.request) await navigator.locks.request('sfl-sync',run); else await run();
    } catch (e) {
      message = '同步失败：' + (e?.message || '请刷新后重试');
      GM_setValue(key+':retry',Date.now()+600000);
    } finally { busy = false; refresh(); fillTitles(); }
  }

  // 只写入本脚本创建的元素；不改动 Steam 的拥有、愿望单标签。
  const selector = store ? 'a[href*="/app/"],[data-ds-appid],[data-app-id],[data-appid]' : 'a[href*="/app/"]';
  const marked = new Map(), pending = new Set();
  let banner, frame = 0, launcher;
  function appId(el) {
    if (el.matches('a[href]')) {
      try {
        const u = new URL(el.getAttribute('href'),location.href);
        if (!['store.steampowered.com','steamcommunity.com'].includes(u.hostname)) return '';
        return u.pathname.match(/^\/(?:agecheck\/)?app\/(\d+)(?:\/|$)/)?.[1] || '';
      } catch { return ''; }
    }
    return el.dataset.dsAppid || el.dataset.appId || el.dataset.appid || '';
  }
  function unmark(el) {
    const old = marked.get(el);
    if (!old) return;
    old.badge.remove(); el.classList.remove('sfl-position'); marked.delete(el);
  }
  function mark(el) {
    const id = appId(el), game = validApp(id) && data.games[id];
    const old = marked.get(el);
    if (!game || (game.excluded && !store) || game.owners.includes(uid) || (store && (el.closest('.ds_owned,.screenshot,.live_streams_ctn') || el.querySelector('.ds_owned_flag')))) return unmark(el);
    if (!el.matches('a') && el.querySelector(`a[href*="/app/${id}/"]`)) return unmark(el);
    const parent = el.parentElement?.closest(selector);
    if (parent && appId(parent) === id && marked.has(parent)) return unmark(el);
    if (old?.id === id && old.badge.parentNode === el) return;
    unmark(el);
    const badge = node('span',store ? `家庭库 · ${game.owners.length}份` : ' [家庭库]', 'sfl-badge');
    if (game.excluded) {
      badge.textContent = '不可共享'; badge.className += ' sfl-excluded';
    }
    if (store) badge.title = `家庭库拥有者：${ownerNames(game) || '未提供'}`;
    if (store && getComputedStyle(el).position === 'static') el.classList.add('sfl-position');
    el.append(badge); marked.set(el,{id,badge});
  }
  function detail() {
    if (!store && !tooltip) return;
    const id = (tooltip ? location.hash.match(/^#\/?app\/(\d+)/) : location.pathname.match(/^\/app\/(\d+)/))?.[1];
    const game = id && data.games[id];
    const target = game && document.querySelector(tooltip ? '#game_score' : '.queue_and_playtime, #appHubAppName, .apphub_AppName, #game_area_purchase');
    if (!target) { banner?.remove(); banner = null; return; }
    if (banner?.isConnected && banner.dataset.sfl === id) return;
    banner?.remove();
    const own = game.owners.includes(uid);
    banner = node('div',`${own?'本人拥有 · ':''}${game.excluded?'不可家庭共享':'可家庭共享'}${game.owners.length?` · ${game.owners.length} 份`:''}　`,'sfl-banner');
    if (game.excluded) banner.style.background = '#694329';
    banner.dataset.sfl = id;
    if (tooltip) banner.append(ownerNames(game));
    else {
      const more = node('details'); more.append(node('summary','查看贡献者'),node('div',ownerNames(game)+' · 获取时间：'+date(game.acquired*1000)));
      const play = node('a','用 Steam 打开'); play.href = `steam://launch/${id}/Dialog`;
      if (own || !game.excluded) banner.append(play);
      if (game.owners.length) banner.append(more);
    }
    target.after(banner);
  }
  function flush() {
    frame = 0;
    for (const el of marked.keys()) if (!el.isConnected) unmark(el);
    for (const root of pending) {
      if (!root.isConnected || tooltip) continue;
      let ancestor = root.parentElement;
      while (ancestor && !pending.has(ancestor)) ancestor = ancestor.parentElement;
      if (ancestor) continue;
      if (marked.has(root) || root.matches(selector)) mark(root);
      root.querySelectorAll(selector).forEach(mark);
    }
    pending.clear(); detail();
  }
  function queue(el) { if (el) pending.add(el); if (!frame) frame = requestAnimationFrame(flush); }
  const observer = new MutationObserver(records => {
    for (const r of records) {
      if (r.type === 'attributes') { queue(r.target); continue; }
      if (r.removedNodes.length && marked.size) queue(marked.has(r.target) ? r.target : null);
      for (const n of r.addedNodes) {
        if (n.nodeType !== 1 || n.matches('.sfl-badge,.sfl-banner')) continue;
        queue(n);
        if (n.matches('.ds_owned_flag')) queue(n.parentElement?.closest(selector));
      }
    }
  });
  function refresh() {
    observer.disconnect(); pending.clear();
    for (const el of marked.keys()) unmark(el);
    banner?.remove(); banner = null;
    if (launcher) launcher.textContent = busy ? '同步中…' : `家庭库 ${Object.keys(data.games).length}${message.startsWith('同步失败')?' !':''}`;
    if (launcher && dialog.open) render();
    if (!Object.keys(data.games).length) return;
    queue(document.body);
    observer.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['href','data-ds-appid','data-app-id','data-appid']});
  }
  const style = node('style',`
    .sfl-position{position:relative!important}.sfl-badge{display:inline-block!important;background:#087969!important;color:white!important;font:600 12px/20px system-ui!important;padding:0 6px!important;border-radius:3px;white-space:nowrap;${store?'position:absolute;top:3px;left:3px;z-index:8;':''}}
    .sfl-banner{clear:both;background:#114849;color:#dffefa;padding:10px 14px;margin:10px auto;font:14px/1.7 system-ui;max-width:940px;overflow-wrap:anywhere}.sfl-banner a{color:#9df8ef}.sfl-banner summary{cursor:pointer}
  `);
  style.textContent += '.sfl-badge.sfl-excluded{background:#92471d!important}';
  document.head.append(style);
  function bind(id) {
    uid = validID(id) ? id : ''; key = 'sfl:v2:' + uid;
    aliases = store && uid ? GM_getValue(key+':aliases',{}) : {};
    data = uid ? load() : empty(); refresh();
    if (!uid) return;
    const watched = key;
    if (store) GM_addValueChangeListener(watched+':aliases',(_k,_a,value,remote)=>{
      if (remote && key===watched) { aliases = value || {}; refresh(); }
    });
    GM_addValueChangeListener(watched,(_k,_a,_b,remote) => {
      if (remote && key === watched) { data = load(); message = ''; refresh(); if (store) fillTitles(); }
    });
  }
  window.addEventListener('hashchange',detail);
  window.addEventListener('popstate',detail);
  if (!store) {
    bind(GM_getValue(activeKey,''));
    GM_addValueChangeListener(activeKey,(_k,_a,id) => bind(id)); return;
  }

  // 管理窗口用 Shadow DOM 隔离样式。所有外部文字只经 textContent 写入。
  const host = node('div'), shadow = host.attachShadow({mode:'closed'});
  const dialog = node('dialog'), body = node('section');
  launcher = button('家庭库',open); launcher.id = 'launch';
  shadow.append(node('style',`
    :host{all:initial}button,input,dialog{font:14px/1.55 system-ui;color:#eaf6ff}button,input{background:#254965;border:1px solid #46708a;padding:6px 11px;border-radius:5px}button{cursor:pointer}button:hover{background:#346885}button:disabled{opacity:.5;cursor:default}#launch{position:fixed;bottom:18px;right:18px;z-index:2147483646;background:#105955;box-shadow:0 3px 16px #0006}
    dialog{margin:auto;width:min(730px,88vw);max-height:82vh;padding:18px;background:#132434;border:1px solid #386280;border-radius:10px;overflow:auto;overflow-wrap:anywhere}dialog::backdrop{background:#040d18bb}header,.row{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:10px 0}header{justify-content:space-between;font-size:19px}p{color:#b5d2e5;margin:9px 0}a{color:#87e6dc;text-decoration:none}a:hover{text-decoration:underline}label{cursor:pointer}input{max-width:85%}input[type=checkbox]{accent-color:#22bdab;vertical-align:middle}article{padding:8px 0;border-top:1px solid #29435a}small{display:block;color:#acc6db}i,b{display:block;height:7px;border-radius:4px}i{background:#4f80ac;margin:5px 0}b{background:#32c7ae}.danger{color:#ffb7af}#list{max-height:39vh;overflow:auto}
    select{font:14px system-ui;color:#eaf6ff;background:#254965;border:1px solid #46708a;padding:7px;border-radius:5px;max-width:100%}.member{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}.member button{color:#8df2e0}
  `),launcher,dialog);
  const header = node('header','Steam 家庭库 · 2.5.0'); header.append(button('关闭',()=>dialog.close()));
  dialog.append(header,body); document.body.append(host);
  function open() { render(); if (!dialog.open) dialog.showModal(); }
  GM_registerMenuCommand('打开家庭库 / 同步设置',open);
  function check(label,value,fn) {
    const l = node('label'), input = node('input'); input.type = 'checkbox'; input.checked = value;
    input.onchange = () => fn(input.checked); l.append(input,' '+label); return l;
  }
  let inventory = false, query = '', page = 0, member = '', ownership = '', sharing = '';
  const han = /\p{Script=Han}/u;
  let titles = {}, pendingTitles = new Map(), running = false, notice, retryTimer;
  const displayName = (id,g) => han.test(g.name) ? g.name : titles[id]?.zh || g.name;
  dialog.addEventListener('close',()=>pendingTitles.clear());
  const needsTitle = id => validApp(id) && (!(titles[id]?.reviewUntil>Date.now()) || (!han.test(data.games[id].name) && !(titles[id]?.until>Date.now())));
  function storeItems(batch) {
    const country = text(session().country).toUpperCase();
    const input = {ids:batch.map(id=>({appid:Number(id)})),context:{language:'schinese',country_code:/^[A-Z]{2}$/.test(country)?country:'US'},data_request:{include_reviews:true}};
    return new Promise((resolve,reject)=>GM_xmlhttpRequest({
      method:'GET',anonymous:true,timeout:15000,
      url:'https://api.steampowered.com/IStoreBrowseService/GetItems/v1/?input_json='+encodeURIComponent(JSON.stringify(input)),
      onerror:reject,ontimeout:reject,onabort:reject,onload:r=>{
        try {
          const items=JSON.parse(r.responseText)?.response?.store_items;
          if (r.status!==200 || !Array.isArray(items) || !items.length) throw Error();
          resolve(new Map(items.map(i=>[String(i.id),i])));
        } catch (e) { reject(e); }
      }
    }));
  }
  function paintScore(el,entry) {
    const r=entry?.rating;
    el.title='Steam 全语言评测';
    el.style.color='#acc6db';
    if (!r) { el.textContent=entry?.reviewUntil?'暂无评测数据':'评测 —'; return; }
    if (!r.count) { el.textContent='暂无评测'; return; }
    el.textContent=`${r.label || '暂无评级'} · ${r.percent}% 好评 · ${r.count.toLocaleString('zh-CN')} 条评测`;
    el.style.color=r.percent>=70?'#80d5ff':r.percent>=40?'#ffd094':'#ff9990';
  }
  function updateRows() {
    for (const [id,{link,score}] of pendingTitles) {
      if (!data.games[id]) continue;
      const title=displayName(id,data.games[id]);
      if (title!==link.textContent) { link.title=link.textContent; link.textContent=title; }
      paintScore(score,titles[id]);
      if (!needsTitle(id)) pendingTitles.delete(id);
    }
  }
  function jump(label,url) {
    const a=node('a',label); a.href=url; a.target='_blank'; a.rel='noopener noreferrer'; return a;
  }
  function progress() {
    if (!notice || !dialog.open) return;
    const ids = Object.keys(data.games), left = ids.filter(needsTitle).length;
    notice.textContent = `名称与评测 ${ids.length-left}/${ids.length} · 含中文 ${ids.filter(id=>han.test(displayName(id,data.games[id]))).length}`;
    if (left && GM_getValue('sfl:zh:retry',0)>Date.now()) notice.textContent+=' · 稍后重试';
  }
  async function fillTitles() {
    if (!uid || busy || running || !data.time) return;
    clearTimeout(retryTimer);
    running = true;
    async function work() {
      const current = key, generation = GM_getValue(key+':generation',0);
      titles = GM_getValue(current+':zh',{});
      const active = ()=>key===current && data.time && GM_getValue(current+':generation',0)===generation && session().id===uid;
      const queue = new Set(Object.keys(data.games).filter(needsTitle));
      progress();
      while (queue.size && active()) {
        const wait = GM_getValue('sfl:zh:retry',0)-Date.now();
        if (wait>0) { retryTimer=setTimeout(fillTitles,wait+100); return; }
        const batch=[];
        for (const source of [pendingTitles.keys(),queue]) for (const id of source) {
          if (batch.length>=30) break;
          if (queue.delete(id) && data.games[id] && needsTitle(id)) batch.push(id);
        }
        if (!batch.length) continue;
        try {
          const items=await storeItems(batch);
          if (!active()) return;
          for (const id of batch) {
            const item=items.get(id), old=titles[id] || {}, name=text(item?.name);
            const r=item?.reviews?.summary_filtered;
            const ok=item?.success===1, day=86400000;
            const valid=r && Number.isSafeInteger(r.review_count) && r.review_count>=0 && Number.isFinite(r.percent_positive) && r.percent_positive>=0 && r.percent_positive<=100;
            const rating=valid?{count:r.review_count,percent:r.percent_positive,label:text(r.review_score_label)}:ok?null:old.rating;
            titles[id]={zh:han.test(name)?name:old.zh || '',until:Date.now()+(han.test(name)?90:7)*day,rating,reviewUntil:Date.now()+(ok?7:1)*day};
          }
          GM_setValue(current+':zh',titles);
          updateRows();
          progress();
        } catch {
          GM_setValue('sfl:zh:retry',Date.now()+300000);
          progress();
          retryTimer=setTimeout(fillTitles,300100);
          return;
        }
        await new Promise(r=>setTimeout(r,2100));
      }
    }
    const snapshot=data.time;
    try {
      if (navigator.locks?.request) await navigator.locks.request('sfl-zh',{ifAvailable:true},lock=>{
        if (lock) return work();
        retryTimer=setTimeout(fillTitles,15000);
      }); else await work();
    } finally { running=false; if (snapshot!==data.time && data.time) fillTitles(); }
  }
  function showGames(id = '',state = '') {
    inventory = true; member = id; ownership = ''; sharing = state; query = ''; page = 0; render();
  }
  render = () => {
    pendingTitles.clear(); notice=null;
    if (!uid) { body.replaceChildren(node('p','未识别 Steam 账号。请登录 Steam 商店后刷新；若仍无效，请在商店首页重试。')); return; }
    const rows = Object.entries(data.games);
    const sync = button('立即同步',()=>scan(true)); sync.disabled = busy;
    const clear = button('清除当前缓存',()=>{
      if (!confirm('清除当前账号的家庭库记录并关闭自动同步？')) return;
      GM_setValue(key+':generation',Date.now()); GM_setValue(key+':auto',false);
      GM_deleteValue(key); if (GM_getValue(activeKey,'') === uid) GM_deleteValue(activeKey);
      GM_deleteValue(key+':zh'); titles={};
      data = empty(); message = '已清除缓存'; inventory = false; refresh();
    }); clear.className = 'danger'; clear.disabled = busy;
    const actions = node('div',null,'row');
    actions.append(sync,inventory ? button('返回贡献统计',()=>{inventory=false; render();}) : button('查看全部库存',()=>showGames()),clear);
    const options = node('div',null,'row');
    options.append(check('访问商店时自动同步（24 小时）',auto(),v=>GM_setValue(key+':auto',v)),
      check('在其乐显示此账号的家庭标记',GM_getValue(activeKey,'')===uid,v=>{
        if (v) GM_setValue(activeKey,uid); else if (GM_getValue(activeKey,'')===uid) GM_deleteValue(activeKey);
        render();
      }));
    body.replaceChildren(node('div',`${data.name || '未同步'} · ${memberName(uid)} · 共 ${rows.length} 款（含本人）`),
      node('p',`上次同步：${date(data.time)}　${message}`),actions,options);
    if (!rows.length) return;
    const blocked = rows.filter(([,g])=>g.excluded).length;
    const complete=rows[0][1].excluded !== undefined;
    if (!inventory && complete) actions.append(button(`查看不可共享（${blocked}）`,()=>showGames('','no')));
    notice=node('small'); body.append(node('p',`可共享 ${rows.length-blocked} 款 · 不可共享 ${complete?blocked:'—'} 款`),notice);
    const wasOpen=dialog.open;
    if (wasOpen) progress(); else queueMicrotask(progress);
    const ids = Object.keys(data.members);
    const label = id => {
      const name = memberName(id);
      const duplicate = ids.some(other=>other!==id && memberName(other)===name);
      return name + (duplicate ? ` · ${id.slice(-6)}` : '') + (id===uid && name!=='我'?'（我）':'');
    };
    if (!inventory) {
      const counts = new Map(ids.map(id=>[id,{total:0,solo:0,blocked:0}]));
      for (const [,game] of rows) for (const id of game.owners) {
        const c = counts.get(id); if (c) { if (game.excluded) c.blocked++; else { c.total++; if (game.owners.length===1) c.solo++; } }
      }
      const max = Math.max(1,...Array.from(counts.values(),c=>c.total));
      body.append(node('p','贡献条仅统计可共享游戏 · 青色为单独拥有，蓝色为多人拥有'));
      for (const [id,c] of counts) {
        const row = node('article'), head = node('div',null,'member');
        const controls = node('div',null,'row');
        controls.append(button(aliases[id]?'改备注':'备注',()=>editAlias(id)),button('查看游戏 ›',()=>showGames(id)));
        head.append(node('span',`${label(id)}　可共享 ${c.total}（单独 ${c.solo} · 多人 ${c.total-c.solo}） · 不可共享 ${complete?c.blocked:'—'}`),controls);
        row.append(head);
        const bar = node('i'), solo = node('b'); bar.style.width = 100*c.total/max+'%'; solo.style.width = 100*c.solo/(c.total||1)+'%';
        bar.append(solo); row.append(bar); body.append(row);
      }
      return;
    }
    rows.sort((a,b)=>b[1].acquired-a[1].acquired);
    if (!ids.includes(member)) member = '';
    const filters = node('div',null,'row');
    function picker(title,entries,value,change) {
      const select = node('select'); select.setAttribute('aria-label',title);
      for (const [key,name] of entries) {
        const opt = node('option',name); opt.value = key; select.append(opt);
      }
      select.value = value;
      select.onchange = ()=>{change(select.value); page=0; draw();};
      filters.append(select);
    }
    picker('拥有者',[['','全部成员'],...ids.map(id=>[id,label(id)])],member,v=>{member=v;});
    picker('拥有方式',[['','全部游戏'],['solo','单独拥有'],['multi','多人拥有']],ownership,v=>{ownership=v;});
    picker('共享状态',[['','全部共享状态'],['yes','可共享'],['no','不可共享']],sharing,v=>{sharing=v;});
    const search = node('input'), nav = node('div',null,'row'), list = node('div'); list.id='list';
    search.placeholder = '游戏名、AppID 或成员'; search.value = query;
    function draw() {
      const q = query.trim().toLowerCase();
      const matches = rows.filter(([id,g])=>{
        if (member && !g.owners.includes(member)) return false;
        if (sharing && Boolean(g.excluded)!==(sharing==='no')) return false;
        if (ownership==='solo' && g.owners.length!==1) return false;
        if (ownership==='multi' && g.owners.length<2) return false;
        return !q || `${id} ${displayName(id,g)} ${g.name} ${g.alt || ''} ${ownerNames(g)} ${g.owners.map(o=>data.members[o]).join(' ')}`.toLowerCase().includes(q);
      });
      const pages = Math.max(1,Math.ceil(matches.length/40)); page = Math.max(0,Math.min(page,pages-1));
      const prev = button('上一页',()=>{page--;draw();}), next = button('下一页',()=>{page++;draw();});
      prev.disabled = !page; next.disabled = page===pages-1;
      nav.replaceChildren(prev,`${page+1} / ${pages} · ${matches.length} 款`,next);
      list.replaceChildren();
      pendingTitles.clear();
      if (!matches.length) list.append(node('p','没有符合条件的游戏，请更换筛选条件或清空搜索。'));
      for (const [id,g] of matches.slice(page*40,page*40+40)) {
        const row = node('article'), link = node('a',g.name); link.href = `https://store.steampowered.com/app/${id}/`; link.target='_blank'; link.rel='noopener noreferrer';
        link.textContent=displayName(id,g);
        link.title=link.textContent!==g.name?g.name:g.alt || '';
        const score=node('small'); paintScore(score,titles[id]);
        if (needsTitle(id)) pendingTitles.set(id,{link,score});
        const status = node('span',g.excluded?'不可共享　':'可共享　');
        status.style.color = g.excluded?'#ffc084':'#63e7bc';
        if (g.excluded) status.title = `Steam 排除码：${g.excluded}`;
        const owners = g.owners.length ? `${g.owners.length===1?'单独拥有':g.owners.length+' 人拥有'}：${g.owners.map(label).join('、')}` : '拥有者未提供';
        const links=node('small');
        links.append(jump('商店 ↗',link.href),'　',jump('玩家评测 ↗',link.href+'#app_reviews_hash'),'　',jump('SteamDB ↗',`https://steamdb.info/app/${id}/`));
        row.append(status,link,score,node('small',`${owners} · ${date(g.acquired*1000)}`),links); list.append(row);
      }
      list.scrollTop = 0;
    }
    search.oninput = ()=>{query=search.value;page=0;draw();}; filters.append(search); body.append(filters,nav,list); draw();
  };
  function start() {
    const {id} = session(); bind(id);
    if (uid) {
      titles=GM_getValue(key+':zh',{});
      const watched=key;
      GM_addValueChangeListener(key+':zh',(_k,_old,value,remote)=>{
        if (!remote || watched!==key) return;
        titles=value || {}; progress();
        updateRows();
      });
    }
    if (uid && auto() && !fresh(data) && GM_getValue(key+':retry',0)<=Date.now()) scan(false);
    else if (uid && (auto() || Object.values(data.games)[0]?.excluded!==undefined)) fillTitles();
  }
  start();
  if (!uid && document.readyState !== 'complete') window.addEventListener('load',start,{once:true});
})();
