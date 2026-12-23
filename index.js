import {contextKey, current, graph, history, matches, navigate, sample, speaker, stem} from './core.js';
import {plot} from './map.js';

const get = () => window.SillyTavern.getContext();
const ctx = get();
const themeNames = ['星穹夜航','晴窗手札'];
const prefs = ctx.extensionSettings.timelineProTT ??= {
    vertical: false, markColor: '#df774d', legend: true, radius: 8, currentOnly: false,
};
const save = () => get().saveSettingsDebounced();
const el = (type, text, cls) => {
    const item = document.createElement(type);
    if (text != null) item.textContent = text;
    if (cls) item.className = cls;
    return item;
};
const btn = (text, action, title) => {
    const b = el('button',text);
    b.type = 'button';
    if (title) b.title = title;
    b.onclick = action;
    return b;
};
function changeTheme(index) {
    const select = document.querySelector('#themes');
    const name = themeNames[index];
    if (!select || ![...select.options].some(x => x.value === name)) {
        window.toastr?.info('请先从仓库 themes 目录导入「'+name+'」主题。');
        return;
    }
    select.value=name;
    select.dispatchEvent(new Event('change',{bubbles:true}));
}
function toggleTheme() {
    changeTheme(document.querySelector('#themes')?.value === themeNames[0] ? 1 : 0);
}
async function post(url, body, signal) {
    const response = await fetch(url,{method:'POST', headers:get().getRequestHeaders(),
        body:JSON.stringify(body),cache:'no-store',signal});
    if (!response.ok) throw Error('会话读取失败（HTTP '+response.status+'）');
    return response.json();
}
let dialog;
function openTimeline(demo = false, initialQuery = '') {
    if (dialog?.open) {dialog.querySelector('input')?.focus();return;}
    const box = el('dialog', null, 'tpt');
    dialog = box;
    box.id = 'timeline-pro-tt';
    box.setAttribute('aria-label','时序图');
    // Only static UI strings are HTML. All user, file and message data uses textContent.
    box.innerHTML = [
        '<header><div><small>TIMELINE  /  TT</small><b>时序图</b></div><span data-stats></span>',
        '<button data-mode></button><button data-refresh title="重新读取会话">刷新</button>',
        '<button data-close aria-label="关闭时间线" title="关闭 (Esc)">✕</button></header>',
        '<section class="tp-tools"><input type="search" autocomplete="off" placeholder="搜索正文、发言人或 #楼层" aria-label="搜索时间线">',
        '<button data-prev title="上一条 (Shift+Enter)">↑</button><button data-next title="下一条 (Enter)">↓</button>',
        '<span data-count aria-live="polite"></span><button data-book aria-pressed="false">◆ 书签</button>',
        '<button data-fork aria-pressed="false">分岔</button><button data-path>当前路径</button></section>',
        '<div data-warning role="status" hidden></div><main><section class="tp-map">',
        '<canvas tabindex="0" aria-label="时间线图。拖动平移，滚轮缩放，左右方向键选择上一条或下一条。"></canvas>',
        '<output hidden></output><nav><button data-fit>全图</button><button data-zoomout aria-label="缩小">−</button>',
        '<button data-zoomin aria-label="放大">＋</button><button data-rotate title="切换横向和纵向">转向</button></nav>',
        '<div class="tp-legend"></div><div class="tp-empty"></div></section>',
        '<aside></aside></main><footer>拖动平移　·　滚轮缩放　·　单击预览　·　双击定位　·　Esc 关闭</footer>',
    ].join('');
    const $ = sel => box.querySelector(sel);
    const ui = key => $('[data-'+key+']');
    const input = $('input'), aside = $('aside'), empty = $('.tp-empty'), legend = $('.tp-legend');
    let data, model, view, selection, refs, entries = [], request, activePerson='', marks=false, forks=false;
    let working=false, only=prefs.currentOnly, searchDelay;
    input.value=initialQuery;
    const alert = message => {ui('warning').textContent=message;ui('warning').hidden=!message;};
    function setToggle(key,value) {ui(key).setAttribute('aria-pressed',String(value));}
    function emptyState(text) {
        empty.hidden=false;
        empty.replaceChildren(el('b',text));
        if (!demo) empty.append(btn('查看示例图',()=>{demo=true;load();}));
    }
    async function go(n, ref, fork=false, swipeId=null, swipeText) {
        if (demo || working || !n || !ref) return;
        working=true;
        alert('');
        try {
            // Resolve before switching sessions, and validate the owner again in navigate().
            const branch = fork ? (await import('/scripts/bookmarks.js')).branchChat : null;
            if (fork && !branch) throw Error('当前版本未提供分支接口。');
            const {hydrateChatMessageSwipes:hydrate,isGenerating} = await import('/script.js');
            await navigate({get,owner:data.owner,ref,depth:n.depth,fork,swipeId,swipeText,branch,hydrate,isGenerating});
            box.close();
        } catch(err) {
            alert('未能完成操作。'+err.message);
        } finally {working=false;}
    }
    function details(n, i=0) {
        if (!n) return;
        selection=n;
        const ref = n.refs[i], m = ref.m;
        refs=ref;
        aside.replaceChildren();
        const head=el('div',null,'tp-by');
        head.append(el('strong',speaker(m)),el('span','#'+n.depth));
        head.style.setProperty('--tp-person',view.tint(n));
        aside.append(head);
        if (m.send_date) aside.append(el('time',String(m.send_date)));
        if (n.mark) aside.append(el('div','◆  '+n.mark,'tp-mark'));
        const session=el('select');
        session.setAttribute('aria-label','选择所属会话');
        n.refs.forEach(({name}, k)=>session.add(new Option((name===data.id?'● ':'')+name,String(k))));
        session.value=String(i);
        session.onchange=()=>details(n,Number(session.value));
        aside.append(el('small','所属会话 · '+n.refs.length),session);
        const text=el('article',m.mes||'（空消息）');
        let swipeId=null;
        if (m.tt_swipe_cold && !demo) {
            aside.append(btn('读取候选回复',async e=>{
                e.currentTarget.disabled=true;
                try {
                    const {hydrateChatMessageSwipes}=await import('/script.js');
                    if (contextKey(get())!==data.owner || current(get())!==ref.name ||
                        get().chat[n.depth]!==m || !await hydrateChatMessageSwipes(n.depth)) throw Error('楼层已变化，请刷新');
                    if (refs===ref) details(n,i);
                } catch(err) {alert(err.message);}
            }));
        } else if (m.swipes?.length > 1) {
            const choice = el('select');
            choice.setAttribute('aria-label','候选回复');
            choice.add(new Option('当前正文 · '+m.swipes.length+' 个版本',''));
            m.swipes.forEach((s,k)=>{
                if (typeof s==='string' && k!==m.swipe_id) choice.add(new Option('候选 '+(k+1)+'　'+s.slice(0,23),String(k)));
            });
            choice.onchange=()=>{
                swipeId=choice.value===''?null:Number(choice.value);
                text.textContent=swipeId===null?m.mes:m.swipes[swipeId];
                text.scrollTop=0;
                forkBtn.textContent=swipeId===null?'新建分支':'从候选分支';
                confirm.hidden=true;
            };
            aside.append(choice);
        }
        text.tabIndex=0;
        aside.append(text);
        const links = el('div',null,'tp-links');
        if (n.parent!==model.root) links.append(btn('← 上一楼',()=>focus(n.parent)));
        n.children.forEach(child=>links.append(btn('↳ '+child.text.slice(0,13),()=>focus(child),child.text.slice(0,160))));
        const target = stem(m.extra?.bookmark_link);
        if (target && model.tips.has(target)) links.append(btn('打开书签路径',()=>focus(model.tips.get(target))));
        if (links.childNodes.length) aside.append(links);
        const buttons = el('div', null, 'tp-actions');
        const jump=btn('定位原楼层',()=>go(n,ref));
        const confirm=el('div',null,'tp-confirm');
        confirm.hidden=true;
        const forkBtn=btn('新建分支',()=>{
            confirm.replaceChildren(el('span','将从 #'+n.depth+(swipeId===null?'':' 的候选 '+(swipeId+1))+' 创建并打开新会话，保留原会话。'),
                btn('确认创建',()=>go(n,ref,true,swipeId,text.textContent)),btn('返回',()=>{confirm.hidden=true;}));
            confirm.hidden=false;
            confirm.scrollIntoView({block:'nearest'});
        });
        buttons.append(jump,forkBtn);
        if (!demo) aside.append(buttons,confirm);
        else aside.append(el('small','示例图 · 不会写入会话'));
        updateCount();
    }
    function updateCount() {
        const index=entries.indexOf(selection);
        ui('count').textContent=(index<0?'–':index+1)+' / '+entries.length;
    }
    function focus(n,reset=false) {
        if (!n) return;
        details(n);view.center(n,reset);
    }
    function step(dir) {
        if (!entries.length) return;
        let j=entries.indexOf(selection);
        if(j<0) j=dir>0?-1:0;
        focus(entries[(j+dir+entries.length)%entries.length]);
    }
    function filter(move=true) {
        if (!model) return;
        entries=matches(model.nodes,input.value,activePerson,marks,forks);
        const active = Boolean(input.value.trim()||activePerson||marks||forks);
        view.filter(active ? new Set(entries) : null);
        if (active && move && entries.length) focus(entries[0]);
        updateCount();
        setToggle('book',marks);setToggle('fork',forks);
        for(const b of legend.children) b.setAttribute('aria-pressed',String(b.dataset.person===activePerson));
    }
    function makeLegend() {
        legend.replaceChildren();
        legend.hidden=prefs.legend===false;
        for (const name of model.people.keys()) {
            const b=btn(name,()=>{activePerson=activePerson===name?'':name;filter();});
            b.dataset.person=name;
            b.style.setProperty('--tp-person',view.tint({person:name}));
            b.onpointerenter=()=>view.filter(new Set(entries.filter(n=>n.person===name)));
            b.onpointerleave=()=>filter(false);
            legend.append(b);
        }
    }
    async function load() {
        if (working) return;
        request?.abort(); view?.dispose();clearTimeout(searchDelay);searchDelay=null;
        const {signal} = request = new AbortController();
        view=null;model=null;selection=null;refs=null;entries=[];activePerson='';marks=forks=false;
        aside.replaceChildren();legend.replaceChildren();alert('');
        $('canvas').getContext('2d').clearRect(0,0,$('canvas').width,$('canvas').height);
        ui('count').textContent='';
        setToggle('book',false);setToggle('fork',false);
        ui('mode').textContent=demo?'返回会话':only?'仅当前会话':'全部会话';
        ui('stats').textContent=demo?'示例':'';
        empty.hidden=false;empty.textContent='正在整理会话…';
        try {
            const snapshot = demo ? sample() : await history(get(),(path,body)=>post(path,body,signal),
                {signal,only,progress:(done,total)=>{if(!signal.aborted) empty.textContent='读取会话 '+done+' / '+total;}});
            if (signal.aborted) return;
            if (!demo && (contextKey(get())!==snapshot.owner || current(get())!==snapshot.id)) throw Error('会话已切换，请刷新。');
            data=snapshot;
            if(!data.sessions.size) {emptyState('还没有可显示的聊天记录');return;}
            model=graph(data);empty.hidden=true;
            ui('stats').textContent=(demo?'示例　':'')+data.sessions.size+' 个会话　·　'+model.nodes.length+' 个节点';
            if (data.errors.length) alert(data.errors.slice(0,3).join(' · '));
            view=plot($('.tp-map'),model,details,n=>go(n,n.refs[0]),prefs);
            const n=model.tips.get(data.id) || model.nodes[0];
            makeLegend();details(n);view.select(n);filter(false);
            if(input.value.trim() && entries.length) requestAnimationFrame(()=>{if(!signal.aborted)focus(entries[0]);});
        } catch(err) {
            if(!signal.aborted) emptyState(err.message || '未能读取会话，请刷新重试。');
        }
    }
    // TT replaces the content of #custom-style on theme changes. Repaint in place
    // so the current filter, viewport and an open reply preview all survive.
    const styleWatcher = new MutationObserver(()=>{
        if (!view) return;
        view.recolor();
        for (const b of legend.children) b.style.setProperty('--tp-person',view.tint({person:b.dataset.person}));
        if (selection) $('.tp-by')?.style.setProperty('--tp-person',view.tint(selection));
    });
    const sheet=document.getElementById('custom-style');
    if (sheet) styleWatcher.observe(sheet,{childList:true,characterData:true,subtree:true});
    ui('close').onclick=()=>{if(!working)box.close();};
    box.onclose=()=>{styleWatcher.disconnect();request?.abort();view?.dispose();clearTimeout(searchDelay);box.remove();if(dialog===box)dialog=null;};
    box.onclick=e=>{if(e.target===box && !working) box.close();};
    box.oncancel=e=>{if(working)e.preventDefault();};
    ui('refresh').onclick=load;
    ui('mode').onclick=()=>{
        if (working) return;
        if (demo) demo=false;
        else {only=!only;prefs.currentOnly=only;save();}
        load();
    };
    ui('prev').onclick=()=>step(-1);ui('next').onclick=()=>step(1);
    ui('book').onclick=()=>{marks=!marks;filter();};
    ui('fork').onclick=()=>{forks=!forks;filter();};
    ui('path').onclick=()=>{
        if (!model) return;
        input.value='';activePerson='';marks=forks=false;filter(false);
        focus(model.tips.get(data.id) || model.nodes[0],true);
    };
    ui('fit').onclick=()=>view?.fit();
    ui('rotate').onclick=()=>{if(view){prefs.vertical=view.flip();save();}};
    ui('zoomin').onclick=()=>view?.scale(1.35);
    ui('zoomout').onclick=()=>view?.scale(1/1.35);
    input.oninput=()=>{clearTimeout(searchDelay);searchDelay=setTimeout(()=>{searchDelay=null;filter();},125);};
    box.onkeydown=e=>{
        if (e.key==='Enter' && e.target===input && !e.isComposing) {
            e.preventDefault();
            if (searchDelay) {
                clearTimeout(searchDelay);searchDelay=null;filter(false);
                focus(e.shiftKey?entries.at(-1):entries[0]);return;
            }
            step(e.shiftKey?-1:1);
        }
        if (e.target.tagName==='CANVAS' && ['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)) {
            e.preventDefault();step(['ArrowLeft','ArrowUp'].includes(e.key)?-1:1);
        }
        e.stopPropagation();
    };
    document.body.append(box);box.showModal();input.focus();load();
}

function install() {
    if(document.getElementById('tpt-settings')) return;
    const panel=el('div',null,'extension_container');
    panel.id='tpt-settings';
    panel.innerHTML='<div class="inline-drawer"><div class="inline-drawer-toggle inline-drawer-header"><b>时序图 · Timeline Pro TT</b><div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div></div><div class="inline-drawer-content"><div class="tpt-actions"></div><label>节点大小 <input type="range" min="5" max="12"></label><label>书签颜色 <input type="color"></label><label><input type="checkbox"> 显示发言人图例</label><p>/tl 打开　/tl r 刷新　/tl #12 定位<br>Alt + T 时间线　Alt + Shift + L 切换主题</p></div></div>';
    const list=panel.querySelector('.tpt-actions');
    list.append(btn('打开时间线',()=>openTimeline()),btn('示例',()=>openTimeline(true)),
        ...themeNames.map((name,i)=>btn(name,()=>changeTheme(i))));
    const [range,color,legend]=panel.querySelectorAll('input');
    range.value=prefs.radius??8;color.value=prefs.markColor||'#df774d';legend.checked=prefs.legend!==false;
    range.onchange=()=>{prefs.radius=Number(range.value);save();};
    color.onchange=()=>{prefs.markColor=color.value;save();};
    legend.onchange=()=>{prefs.legend=legend.checked;save();};
    document.querySelector('#extensions_settings')?.append(panel);
    const launch=btn('',()=>openTimeline(),'时序图 · Alt + T');
    launch.id='tpt-launch';launch.setAttribute('aria-label','打开时间线');
    launch.innerHTML='<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="6" cy="5" r="2.6"/><circle cx="6" cy="19" r="2.6"/><circle cx="18" cy="7" r="2.6"/><path d="M6 8v8m0 0c0-7 12 0 12-6"/></svg>';
    document.querySelector('#leftSendForm')?.append(launch);
    const themeSelect=document.querySelector('#themes');
    if (themeSelect) {
        const swap=btn('',toggleTheme,'切换星穹夜航 / 晴窗手札 · Alt + Shift + L');
        swap.id='tpt-swap';swap.setAttribute('aria-label','切换日夜主题');
        swap.innerHTML='<svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="12" cy="12" r="6.5"/><path d="M12 5.5a6.5 6.5 0 0 0 0 13Z" fill="currentColor"/><path d="M12 1v1m0 20v1M1 12h1m20 0h1M4 4l1 1m14 14 1 1M4 20l1-1M19 5l1-1"/></svg>';
        const refresh=()=>{swap.hidden=!themeNames.every(name=>Array.from(themeSelect.options).some(o=>o.value===name));};
        new MutationObserver(refresh).observe(themeSelect,{childList:true,subtree:true});
        refresh();launch.after(swap);
    }
    window.addEventListener('keydown',e=>{
        if(!e.altKey || e.ctrlKey || e.metaKey || e.isComposing || e.repeat) return;
        const letter = e.code?.startsWith('Key') ? e.code.slice(3) : e.key?.toUpperCase();
        if((letter==='T' || e.keyCode===84) && !e.shiftKey) {
            e.preventDefault();if(dialog?.open) dialog.requestClose ? dialog.requestClose() : dialog.querySelector('[data-close]').click();else openTimeline();
        } else if((letter==='L' || e.keyCode===76) && e.shiftKey) {
            e.preventDefault();toggleTheme();
        }
    },true);
    const {SlashCommandParser:parser, SlashCommand:command,SlashCommandArgument:arg,ARGUMENT_TYPE:types}=get();
    const name=parser.commands.tl?'tltt':'tl';
    parser.addCommandObject(command.fromProps({name,callback:(_,value)=>{
        const input=String(value??'').trim();
        if (input==='day' || input==='night') changeTheme(input==='day'?1:0);
        else openTimeline(input==='demo',['r','demo'].includes(input)?'':input);
        return '';
    },unnamedArgumentList:[arg.fromProps({description:'r / demo / day / night / #楼层 / 关键词',typeList:[types.STRING]})],
    helpString:'打开时序图。每次打开均重新读取。'}));
}
install();
