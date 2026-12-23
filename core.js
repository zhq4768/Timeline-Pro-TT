// Timeline Pro TT. Data is scoped to a single open dialog.
export const stem = name => String(name ?? '').replace(/\.jsonl$/i, '');
const present = value => value !== null && value !== undefined && value !== '';
export const role = m => m.is_system ? 'system' : m.is_user ? 'user' : 'actor';
export const speaker = m => String(m.name || (m.is_system ? '系统' : m.is_user ? '我' : '角色'));
export function contextKey(ctx) {
    if (present(ctx.groupId)) return 'g:' + ctx.groupId;
    if (present(ctx.characterId) && ctx.characters?.[ctx.characterId]?.avatar) {
        return 'c:' + ctx.characters[ctx.characterId].avatar;
    }
    return '';
}
export const current = ctx => stem(ctx.chatId ?? ctx.getCurrentChatId?.());
export function messages(raw) {
    if (!Array.isArray(raw)) throw Error('未识别的会话格式');
    const first = raw[0];
    const header = first && typeof first === 'object' && !Object.hasOwn(first, 'mes')
        && ['chat_metadata','character_name','user_name','create_date'].some(field => Object.hasOwn(first,field));
    const rows = header ? raw.slice(1) : raw;
    if (rows.some(m => !m || typeof m.mes !== 'string')) throw Error('会话中有无法读取的楼层');
    return rows;
}
export function key(m) {
    return JSON.stringify([role(m), m.original_avatar || '', speaker(m), m.mes]);
}

export async function history(ctx, post, {signal, progress = () => {}, only = false} = {}) {
    const owner = contextKey(ctx);
    signal?.throwIfAborted();
    if (!owner) throw Error('请先打开一个角色或群聊。');
    const group = owner.startsWith('g:');
    const id = current(ctx);
    const avatar = ctx.characters?.[ctx.characterId]?.avatar;
    const sessions = new Map();
    const errors = [];
    if (id && ctx.chat?.length) sessions.set(id, ctx.chat.slice());
    if (!only) {
        let names;
        try {
            if (group) {
                names = ctx.groups.find(g => String(g.id) === String(ctx.groupId))?.chats;
            } else {
                const rows = await post('/api/characters/chats', {avatar_url: avatar, simple: true});
                names = Object.values(rows).map(row => row.file_name ?? row.file_id);
            }
            if (!Array.isArray(names)) throw Error('会话索引不可用');
        } catch (err) {
            signal?.throwIfAborted();
            if (!sessions.size) throw err;
            names = [];
            errors.push('未读到历史列表，当前只显示打开的会话');
        }
        const queue = [...new Set(names.map(stem).filter(n => n && !sessions.has(n)))].sort();
        const loaded = new Array(queue.length);
        let next = 0, done = 0;
        async function read() {
            while (next < queue.length) {
                signal?.throwIfAborted();
                const k = next++, name = queue[k];
                try {
                    const raw = group ? await post('/api/chats/group/get', {id: name})
                        : await post('/api/chats/get', {avatar_url: avatar, file_name: name});
                    loaded[k] = messages(raw);
                } catch (err) {
                    signal?.throwIfAborted();
                    errors.push('未能读取 ' + name);
                }
                progress(++done, queue.length);
            }
        }
        await Promise.all([read(), read(), read()]);
        signal?.throwIfAborted();
        loaded.forEach((rows, i) => { if (rows?.length) sessions.set(queue[i], rows); });
    }
    if (!sessions.size && errors.length) throw Error(errors.join(' · '));
    return {owner, id, sessions, errors};
}

// A prefix trie keeps identical replies after two different decisions separate.
// The first path occupies lane zero. No recursion even with very long histories.
export function graph({sessions, id}) {
    const root = {i: -1, depth: -1, children: new Map(), refs: [], lane: 0};
    const nodes = [], tips = new Map(), people = new Map();
    let lanes = 0, depth = 0;
    for (const [name, rows] of sessions) {
        let parent = root;
        for (let d = 0; d < rows.length; ++d) {
            const m = rows[d], k = key(m);
            let n = parent.children.get(k);
            if (!n) {
                const lane = parent === root || parent.children.size ? lanes++ : parent.lane;
                n = {i: nodes.length, depth: d, lane, parent, children: new Map(), refs: [],
                    person: speaker(m), type: role(m), text: m.mes, mark: '', active: false};
                nodes.push(n);
                parent.children.set(k, n);
                if (!people.has(n.person)) people.set(n.person, people.size);
            }
            const mark = m.extra?.bookmark_link || (m.is_system && /Bookmark created!/.test(m.mes)
                ? m.mes.match(/file_name="([^"]+)"/)?.[1] : '');
            if (mark) n.mark = String(mark);
            n.refs.push({name, m, identity:k});
            n.active ||= id === name;
            parent = n;
        }
        if (rows.length) tips.set(name, parent);
        depth = Math.max(depth, rows.length);
    }
    for (let i = nodes.length - 1; i >= 0; --i) {
        const n = nodes[i];
        if (n.mark || n.toMark) n.parent.toMark = true;
    }
    return {nodes, root, tips, people, lanes, depth};
}
export function matches(nodes, query, person, marks, forks) {
    const q = query.trim().toLowerCase();
    const floor = /^#\d+$/.test(q) ? Number(q.slice(1)) : null;
    return nodes.filter(n => (!person || n.person === person) && (!marks || n.mark)
        && (!forks || n.children.size > 1 || n.refs.some(r => r.m.extra?.branches?.length))
        && (!q || (floor !== null ? n.depth === floor : n.text.toLowerCase().includes(q)
            || n.person.toLowerCase().includes(q) || n.mark.toLowerCase().includes(q))));
}
export async function navigate({get, owner, ref, depth, fork = false, swipeId = null, swipeText, branch, hydrate, isGenerating}) {
    function check() {
        const ctx = get();
        if (!owner || contextKey(ctx) !== owner) throw Error('当前角色已切换，请重新打开时间线。');
        if (isGenerating?.() || (ctx.streamingProcessor && !ctx.streamingProcessor.isFinished && !ctx.streamingProcessor.isStopped)) throw Error('请等待本轮生成完成。');
        return ctx;
    }
    let ctx = check();
    if (current(ctx) !== ref.name) {
        if (owner.startsWith('g:')) await ctx.openGroupChat(ctx.groupId, ref.name);
        else await ctx.openCharacterChat(ref.name, ctx.characters[ctx.characterId].avatar);
    }
    ctx = check();
    if (fork && swipeId !== null && current(ctx) === ref.name && ctx.chat[depth]?.tt_swipe_cold) {
        if (!hydrate || !await hydrate(depth)) throw Error('未能读取候选回复，请刷新。');
        ctx = check();
    }
    const row = ctx.chat[depth];
    if (!Number.isSafeInteger(depth) || depth < 0 || current(ctx) !== ref.name || !row || key(row) !== (ref.identity ?? key(ref.m))) {
        throw Error('会话已更改，请刷新时间线后重试。');
    }
    if (fork) {
        if (swipeId !== null && (!Number.isInteger(swipeId) || swipeId < 0 ||
            swipeId >= (row.swipes?.length ?? 0) || typeof row.swipes[swipeId] !== 'string' ||
            row.swipes[swipeId] !== (swipeText ?? ref.m.swipes?.[swipeId]))) {
            throw Error('候选回复已变化，请刷新。');
        }
        if (!await branch(depth, {swipeId})) throw Error('酒馆未创建分支。');
        return;
    }
    // TT handles bounded/virtualized chat, lazy mounting and highlighting.
    const jump = ctx.SlashCommandParser?.commands?.['chat-jump'];
    if (!jump) throw Error('当前酒馆缺少 /chat-jump，请更新到近期 Canary。');
    await jump.callback({}, String(depth));
}
export function sample() {
    const a = (mes, extra = {}) => ({name:'灯塔', mes, extra});
    const u = mes => ({name:'旅人', is_user:true, mes});
    const first = [a('港口的钟敲了三下，最后一班船还没有到。'), u('我打开了那本旧航海日志。'),
        a('扉页上是一幅星图。', {bookmark_link:'星图'}), u('循着北极星，走向海边。')];
    const next = [...first, a('潮水刚退，石滩上有两行足迹。'), u('顺着脚印往前走。')];
    return {owner:'', id:'潮汐', errors:[], sessions:new Map([
        ['潮汐', [...next, {...a('远处的灯塔亮了。'), swipes:['远处的灯塔亮了。','天边升起了一轮银月。'], swipe_id:0},
            u('我向塔顶挥手。'), a('光束扫过海面，船帆浮出了晨雾。')]],
        ['礁石', [...next, a('岩缝里有一把铜钥匙。',{bookmark_link:'铜钥匙'}),u('回港。')]],
        ['旧港', [...first,a('一只海鸟停在系船柱上。'),u('回港。'),a('钟楼的门虚掩着。')]],
        ['穹顶', [...first.slice(0,3),u('沿石阶去观星台。'),a('穹顶一点点打开。')]],
    ])};
}
