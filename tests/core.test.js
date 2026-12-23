import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {contextKey,current,messages,history,graph,matches,navigate,sample} from '../core.js';

const msg = (mes, extra={}) => ({name:'A',mes,extra});
const host = () => ({characterId:0,characters:[{avatar:'a.png'}],chatId:'open',chat:[msg('hello')]});
const group = () => ({...host(),groupId:0,groups:[{id:'0',chats:['old','open']}]});
const native = (ctx, log) => {
    ctx.SlashCommandParser={commands:{'chat-jump':{callback:(_,v)=>log.push(['goto',v])}}};
    return {get:()=>ctx,owner:contextKey(ctx),depth:0};
};

test('character 0 and group 0 are owners, a blank page is not', async()=>{
    assert.equal(contextKey(host()),'c:a.png');
    assert.equal(contextKey(group()),'g:0');
    assert.equal(current({getCurrentChatId:()=> '爱.jsonl'}),'爱');
    await assert.rejects(history({},assert.fail),/打开/);
});
test('headerless group and metadata header both preserve floor 0',()=>{
    const m=msg('first');
    assert.deepEqual(messages([m]),[m]);
    assert.deepEqual(messages([{chat_metadata:{}},m]),[m]);
    assert.throws(()=>messages({messages:[m]}));
    assert.throws(()=>messages([null,m]));
    assert.throws(()=>messages([m,{}]));
});
test('list once, prefer live text, de-duplicate, cap concurrency, keep stable order on partial failure',async()=>{
    const ctx=host();
    let calls=0,busy=0,peak=0;
    const result=await history(ctx,async(path,body)=>{
        if(path==='/api/characters/chats'){
            assert.deepEqual(body,{avatar_url:'a.png',simple:true});
            return ['z','a','x','b','bad','a','open'].map(n=>({file_name:n+'.jsonl'}));
        }
        assert.equal(path,'/api/chats/get');
        assert.equal(body.avatar_url,'a.png');
        ++calls;peak=Math.max(peak,++busy);
        await new Promise(resolve=>setTimeout(resolve,body.file_name==='a'?12:1));
        --busy;
        if(body.file_name==='bad') throw Error('offline');
        return [{user_name:'test'},msg(body.file_name)];
    });
    assert.equal(peak,3);assert.equal(calls,5);
    assert.deepEqual([...result.sessions.keys()],['open','a','b','x','z']);
    assert.equal(result.sessions.get('open')[0].mes,'hello');
    assert.equal(result.errors.length,1);
});
test('current only, list fallback, abort',async()=>{
    const ctx=host();
    const one=await history(ctx,assert.fail,{only:true});
    assert.equal(one.sessions.size,1);
    const fallback=await history(ctx,async()=>{throw Error('gone')});
    assert.equal(fallback.sessions.size,1);
    assert.equal(fallback.errors.length,1);
    const c=new AbortController(); c.abort();
    await assert.rejects(history(ctx,assert.fail,{signal:c.signal}),{name:'AbortError'});
});
test('shared prefix, different decisions and identical replies remain separate',()=>{
    const rows=[msg('start'),msg('right'),msg('end')];
    const model=graph({id:'one',sessions:new Map([
        ['one',rows],['two',[msg('start'),msg('left'),msg('end')]],
        ['three',[msg('start'),{...msg('right'),is_user:true}]],
    ])});
    assert.equal(model.nodes.length,6);
    assert.equal(model.nodes[0].refs.length,3);
    assert.equal(model.nodes[0].children.size,3);
    assert.equal(model.lanes,3);
    assert.equal(matches(model.nodes,'END').length,2);
    assert.equal(model.tips.get('two').active,false);
    assert.deepEqual(rows.map(m=>m.mes),['start','right','end']);
});
test('sample, person, mark, fork, floor and bookmark path',()=>{
    const model=graph(sample());
    assert.equal(model.lanes,4);
    assert.equal(matches(model.nodes,'','',true).length,2);
    assert.equal(matches(model.nodes,'','',false,true).length,3);
    assert.equal(matches(model.nodes,'#0','灯塔').length,1);
    assert.equal(matches(model.nodes,'#0','旅人').length,0);
    assert.equal(matches(model.nodes,'回港').length,2);
    assert.ok(model.nodes[0].toMark);
});
test('long histories do not recurse',()=>{
    const rows=Array.from({length:20000},(_,i)=>msg(String(i)));
    const m=graph({sessions:new Map([['long',rows]])});
    assert.equal(matches(m.nodes,'#19999')[0].text,'19999');
});
test('group load and cross-session jump never call the character path',async()=>{
    const ctx=group(), log=[];
    const data=await history(ctx,async(path,payload)=>{
        assert.equal(path,'/api/chats/group/get');
        assert.deepEqual(payload,{id:'old'});
        return [msg('group')];
    });
    ctx.openGroupChat=async(id,name)=>{log.push([id,name]);ctx.chatId=name;ctx.chat=[msg('group')];};
    await navigate({...native(ctx,log),ref:graph(data).tips.get('old').refs[0]});
    assert.deepEqual(log,[[0,'old'],['goto','0']]);
});
test('character switch and native jump use the requested file and floor',async()=>{
    const ctx=host(),log=[];
    ctx.openCharacterChat=async(name,avatar)=>{log.push([name,avatar]);ctx.chatId=name;ctx.chat=[msg('hi'),msg('bye')];};
    await navigate({...native(ctx,log),depth:1,ref:{name:'other',m:msg('bye')}});
    assert.deepEqual(log,[['other','a.png'],['goto','1']]);
});
test('stale text, owner, generation and failed switch refuse actions',async()=>{
    const ctx=host(),log=[];
    const ref=graph(await history(ctx,assert.fail,{only:true})).nodes[0].refs[0];
    const opts={...native(ctx,log),ref,fork:true,branch:assert.fail};
    await assert.rejects(navigate({...opts,owner:'c:gone'}),/角色/);
    await assert.rejects(navigate({...opts,isGenerating:()=>true}),/生成/);
    ctx.streamingProcessor={isFinished:false};
    await assert.rejects(navigate(opts),/生成/);
    ctx.streamingProcessor=null;ctx.chat[0].mes='edited';
    await assert.rejects(navigate(opts),/更改/);
    ctx.openCharacterChat=async()=>{};
    await assert.rejects(navigate({...opts,ref:{name:'other',m:msg('edited')}}),/更改/);
    assert.deepEqual(log,[]);
});
test('a branch using swipe 0 is hydrated and validated against preview text',async()=>{
    const ctx=host(),log=[];
    ctx.chat[0].tt_swipe_cold=true;
    const opts={...native(ctx,log),ref:{name:'open',m:msg('hello')},fork:true,
        swipeId:0,swipeText:'alt',hydrate:async d=>{
            ctx.chat[d].swipes=['alt','hello'];delete ctx.chat[d].tt_swipe_cold;return true;
        },branch:async(d,args)=>{log.push([d,args]);return 'fork';}};
    await navigate(opts);
    await assert.rejects(navigate({...opts,swipeText:'changed'}),/变化/);
    await assert.rejects(navigate({...opts,swipeId:4}),/变化/);
    assert.deepEqual(log,[[0,{swipeId:0}]]);
    assert.equal(ctx.chat[0].mes,'hello');
});
test('two self-contained TT theme files, no remote fonts, scripts or images',()=>{
    for(const name of ['星穹夜航','晴窗手札']){
        const theme=JSON.parse(readFileSync(new URL('../themes/'+name+'.json',import.meta.url),'utf8'));
        assert.equal(theme.name,name);
        assert.match(theme.custom_css,/--tt-action:/);
        assert.doesNotMatch(theme.custom_css,/@import|url\((?!["']?data:image\/svg\+xml)/i);
        assert.equal(theme.hideChatAvatars_enabled,name==='晴窗手札');
        if(name==='星穹夜航')assert.equal(theme.custom_css.match(/data:image\/svg\+xml/g)?.length,2);
    }
});

test('toolbar stays native while the extension panel and hotkeys remain available',()=>{
    const js=readFileSync(new URL('../index.js',import.meta.url),'utf8');
    const styles=readFileSync(new URL('../timeline.css',import.meta.url),'utf8');
    assert.doesNotMatch(js+styles,/leftSendForm|tpt-launch|tpt-swap/);
    assert.match(js,/#extensions_settings/);
    assert.match(js,/Alt \+ T/);
    assert.match(js,/Alt \+ Shift \+ L/);
});

test('office prompt rows keep inactive labels readable and long names wrappable',()=>{
    const readTheme = name => JSON.parse(readFileSync(new URL('../themes/'+name+'.json',import.meta.url),'utf8')).custom_css;
    const css = readTheme('晴窗手札');
    const row = css.match(/li\.completion_prompt_manager_prompt_disabled\{([^}]+)\}/)?.[1] ?? '';
    const label = row.match(/--tt-prompt-ink:(#[a-f0-9]{6})/i)?.[1];
    const paper = row.match(/background:(#[a-f0-9]{6})/i)?.[1];
    const luminance = hex => {
        assert.match(hex, /^#[0-9a-f]{6}$/i);
        const [r,g,b] = hex.slice(1).match(/../g).map(pair => parseInt(pair,16)/255)
            .map(value => value <= .04045 ? value / 12.92 : ((value + .055)/1.055)**2.4);
        return .2126*r + .7152*g + .0722*b;
    };
    assert.ok((luminance(paper)+.05)/(luminance(label)+.05) >= 4.5);
    assert.match(css,/\.completion_prompt_manager_prompt_name\{[^}]*color:var\(--tt-prompt-ink\)[^}]*overflow-wrap:anywhere/);
    assert.match(css,/\.prompt-manager-inspect-action,span\[title\][^{}]+\{color:inherit/);
    assert.doesNotMatch(readTheme('星穹夜航'),/--tt-prompt-ink/);
});
