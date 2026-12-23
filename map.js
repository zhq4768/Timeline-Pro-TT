// Only the canvas is panned. ChatSurface owns the chat DOM.
export function plot(host, graph, select, jump, opts) {
    const canvas = host.querySelector('canvas'), tip = host.querySelector('output');
    const ctx = canvas.getContext('2d');
    const colors = getComputedStyle(host);
    const css = name => colors.getPropertyValue('--tp-' + name).trim();
    let accent, dim, fg, bg, palette;
    function readColors() {
        accent = css('accent'); dim = css('line'); fg = css('text'); bg = css('panel');
        palette = [css('bot'), css('user'), '#c18de0', '#ee9566', '#6c9ee2', '#d77c91', '#8da856'];
    }
    readColors();
    const tint = n => n.mark ? opts.markColor : palette[graph.people.get(n.person) % palette.length];
    let w = 0, h = 0, tx = 0, ty = 0, zoom = 1, selected, hits, vertical = opts.vertical;
    let minZoom = .015, frame = 0, hover, timer, drag, rafCenter = true;
    const location = n => vertical ? [n.lane * 100, n.depth * 72] : [n.depth * 78, n.lane * 106];
    const point = n => {
        const [x,y] = location(n);
        return [x * zoom + tx, y * zoom + ty];
    };
    function draw() {
        frame = 0;
        ctx.clearRect(0, 0, w, h);
        ctx.lineCap = 'round';
        const radius = Math.max(4, Math.min(13, zoom * (opts.radius || 8)));
        const visible = [];
        for (const n of graph.nodes) {
            const [x,y] = point(n);
            if (x > -50 && y > -50 && x < w+50 && y < h+50) visible.push([n,x,y]);
            if (n.parent === graph.root) continue;
            const [a,b] = point(n.parent);
            if (Math.min(a,x)>w || Math.max(a,x)<0 || Math.min(b,y)>h || Math.max(b,y)<0) continue;
            ctx.globalAlpha = hits && !hits.has(n) ? .24 : 1;
            ctx.strokeStyle = n.active ? accent : n.toMark ? opts.markColor : dim;
            ctx.lineWidth = n.active || n.toMark ? 2.6 : 1.5;
            ctx.beginPath();
            ctx.moveTo(a,b);
            if (vertical) ctx.bezierCurveTo(a,(b+y)/2,x,(b+y)/2,x,y);
            else ctx.bezierCurveTo((a+x)/2,b,(a+x)/2,y,x,y);
            ctx.stroke();
        }
        for (const [n,x,y] of visible) {
            const r = radius + (n === selected || n === hover ? 2 : 0);
            ctx.globalAlpha = hits && !hits.has(n) && n !== selected ? .26 : 1;
            if (n === selected || n === hover || n.children.size > 1) {
                ctx.beginPath();
                ctx.arc(x,y,r+5,0,Math.PI*2);
                ctx.strokeStyle = n === selected ? accent : tint(n);
                ctx.lineWidth = n === selected ? 2.5 : 1;
                ctx.stroke();
            }
            ctx.fillStyle = tint(n);
            ctx.strokeStyle = bg;
            ctx.lineWidth = 2;
            ctx.beginPath();
            if (n.mark) {
                ctx.moveTo(x,y-r-3); ctx.lineTo(x+r+3,y);ctx.lineTo(x,y+r+3);
                ctx.lineTo(x-r-3,y);ctx.closePath();
            } else if (n.type === 'user') ctx.roundRect(x-r,y-r,2*r,2*r,3);
            else ctx.arc(x,y,r,0,Math.PI*2);
            ctx.fill();ctx.stroke();
            if (n.refs.some(ref => ref.m.swipes?.length > 1)) {
                ctx.fillStyle = accent;
                ctx.beginPath();ctx.arc(x+r+2,y-r-2,3.2,0,Math.PI*2);ctx.fill();
            }
            if (zoom >= .62 || n === selected) {
                ctx.fillStyle = n === selected ? accent : fg;
                ctx.textAlign = 'center';ctx.font = '11px Consolas, monospace';
                ctx.fillText('#' + n.depth, x, y+r+19);
            }
        }
        ctx.globalAlpha = 1;
    }
    function paint() { if (!frame) frame = requestAnimationFrame(draw); }
    function center(n, reset = false) {
        selected = n;
        if (!n) return;
        if (reset) zoom = 1;
        const [x,y] = location(n);
        tx = w/2 - x*zoom; ty = h/2 - y*zoom;
        hideTip(); paint();
    }
    function fit() {
        const sx = (vertical ? (graph.lanes-1)*100 : (graph.depth-1)*78);
        const sy = (vertical ? (graph.depth-1)*72 : (graph.lanes-1)*106);
        zoom = Math.max(.000001, Math.min(1.45, (w-86)/Math.max(sx,1), (h-110)/Math.max(sy,1)));
        minZoom = Math.min(.015, zoom);
        tx = (w-sx*zoom)/2; ty = (h-sy*zoom)/2-6;
        hideTip(); paint();
    }
    function resize() {
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        w = canvas.clientWidth; h = canvas.clientHeight;
        if (!w || !h) return;
        canvas.width = Math.round(w*dpr); canvas.height = Math.round(h*dpr);
        ctx.setTransform(dpr,0,0,dpr,0,0);
        if (rafCenter && graph.depth < 21 && graph.lanes <= 7) fit();
        else center(selected, rafCenter);
        rafCenter = false;
    }
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    function scale(k,x = w/2,y = h/2) {
        const z = Math.min(3,Math.max(minZoom,zoom*k));
        tx = x + (tx-x)*z/zoom; ty = y + (ty-y)*z/zoom;
        zoom = z; hideTip();paint();
    }
    function find(e) {
        let best, distance = 19;
        for (const n of graph.nodes) {
            const [x,y] = point(n);
            if (Math.abs(x-e.offsetX) > distance || Math.abs(y-e.offsetY)>distance) continue;
            const ds = Math.hypot(x-e.offsetX,y-e.offsetY);
            if (ds < distance) {best=n;distance=ds;}
        }
        return best;
    }
    function hideTip() {
        clearTimeout(timer);tip.hidden = true; hover = null;canvas.style.cursor='grab';
    }
    canvas.onwheel = e => {
        e.preventDefault();
        scale(Math.exp(-Math.sign(e.deltaY)*.19),e.offsetX,e.offsetY);
    };
    canvas.onpointerdown = e => {
        if (e.button !== 0) return;
        hideTip();canvas.setPointerCapture(e.pointerId);
        drag = [e.clientX,e.clientY,tx,ty];canvas.style.cursor='grabbing';
    };
    canvas.onpointermove = e => {
        if (drag) {
            tx = drag[2]+e.clientX-drag[0]; ty = drag[3]+e.clientY-drag[1]; paint();return;
        }
        const n = find(e);
        if (n === hover) return;
        hideTip();hover = n;paint();
        if (!n) return;
        canvas.style.cursor = 'pointer';
        timer = setTimeout(() => {
            tip.textContent = n.person+'  ·  #'+n.depth+'\n'+n.text.slice(0,115);
            tip.hidden=false;
            tip.style.left = Math.max(8,Math.min(w-tip.offsetWidth-8,e.offsetX+15))+'px';
            tip.style.top = Math.max(8,Math.min(h-tip.offsetHeight-8,e.offsetY+18))+'px';
        },235);
    };
    canvas.onpointerleave = () => {hideTip();paint();};
    canvas.onpointercancel = () => {drag=null; hideTip();};
    canvas.onpointerup = e => {
        if (!drag) return;
        const tap = Math.hypot(e.clientX-drag[0],e.clientY-drag[1]) < 6;
        drag=null;hideTip();
        if (tap) {
            const n=find(e);
            if (n) {selected=n;select(n);paint();}
        }
    };
    canvas.ondblclick = e => {const n=find(e); if(n) jump(n);};
    return {fit,scale,tint,center,
        recolor() { readColors();paint(); },
        select(n) { selected=n;paint(); },
        filter(set) { hits=set; paint(); },
        flip() { vertical=!vertical;fit();return vertical; },
        dispose() {
            observer.disconnect();hideTip();cancelAnimationFrame(frame);
            canvas.onpointerup=canvas.onpointercancel=canvas.onpointerdown=canvas.onpointermove=
                canvas.onpointerleave=canvas.onwheel=canvas.ondblclick=null;
        },
    };
}
