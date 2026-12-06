'use strict';
// Optional real-scene sustained rendering smoke in an isolated Chromium profile.
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const { spawn } = require('child_process');
const WebSocket = require('ws');
const { buildWallpaperScenePage } = require('../out/wallpaperScene');
async function main() {
    const [executable, file] = process.argv.slice(2);
    if (!executable || !file) throw Error('Pass Chromium executable and scene.pkg.');
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'wallpaper-render-smoke-'));
    const bytes = fs.readFileSync(file);
    const project = JSON.parse(fs.readFileSync(path.join(path.dirname(file), 'project.json'), 'utf8'));
    let { html } = await buildWallpaperScenePage(path.resolve('.'));
    const matches = [...html.matchAll(/run\('([A-Za-z0-9+/=]+)'\)/g)];
    const encoded = matches[1][1];
    let script = Buffer.from(encoded, 'base64').toString('utf8');
    const end = script.lastIndexOf('})();');
    script = script.slice(0, end) + "setInterval(function(){if(scene)parent.postMessage({type:'smoke-health',stats:scene.stats,paused:scene.paused,clock:!!globalThis.__wallpaperStudioFrameClockPatched},'*');},1000);\n" + script.slice(end);
    html = html.replace(encoded, Buffer.from(script).toString('base64'));
    let report;
    const server = http.createServer((req, res) => {
        if (req.url === '/scene') { res.setHeader('Content-Type', 'text/html'); res.end(html); return; }
        if (req.url === '/pkg') { res.end(bytes); return; }
        if (req.method === 'POST') { let data = ''; req.on('data', c => data += c); req.on('end', () => { res.end('ok'); report(JSON.parse(data)); }); return; }
        res.setHeader('Content-Type', 'text/html');
        res.end(`<!doctype html><style>body{margin:0}iframe{position:fixed;inset:0;width:100%;height:100%;border:0;opacity:0}</style><iframe sandbox="allow-scripts" src="/scene"></iframe><script>
        const frame=document.querySelector('iframe'), health=[], errors=[]; let started=false,done=false;
        function finish(){if(done)return;done=true;fetch('/result',{method:'POST',body:JSON.stringify({started,health,errors})});}
        window.addEventListener('message',async event=>{if(event.source!==frame.contentWindow)return;const m=event.data;
        if(m.type==='renderer-ready'&&!started){started=true;const b=await(await fetch('/pkg')).arrayBuffer();frame.contentWindow.postMessage({type:'load',token:'smoke',bytes:b,key:'smoke',title:'smoke',project:${JSON.stringify(project).replace(/</g,'\\u003c')},properties:{},targetFps:60,maxFps:60},'*',[b]);}
        if(m.type==='scene-ready'){frame.style.opacity='.5';setTimeout(finish,60000);}
        if(m.type==='scene-error'){errors.push(m.message);finish();}
        if(m.type==='smoke-health')health.push(m);
        });setTimeout(finish,95000);
        </script>`);
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    let timer;
    const result = new Promise((resolve, reject) => { report = resolve; timer = setTimeout(() => reject(Error('Render smoke timed out')), 100000); });
    const child = spawn(executable, ['--headless=new', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0', '--user-data-dir=' + profile, '--window-size=1280,720', 'http://127.0.0.1:' + server.address().port], { windowsHide: true, stdio: 'ignore' });
    const exited = new Promise(resolve => child.once('exit', resolve));
    try {
        const value = await result;
        console.log(JSON.stringify({ file, samples: value.health.length, first: value.health[0], last: value.health.at(-1), errors: value.errors }, null, 2));
        if (value.errors.length || value.health.length < 40 || value.health.slice(-5).some(h => h.paused || !h.stats.running)) throw Error('Scene did not sustain rendering');
    } finally {
        clearTimeout(timer); server.close();
        const port = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').trim().split(/\r?\n/);
        const ws = new WebSocket('ws://127.0.0.1:' + port[0] + port[1]);
        await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
        ws.send(JSON.stringify({ id: 1, method: 'Browser.close' })); await exited; ws.close();
    }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
