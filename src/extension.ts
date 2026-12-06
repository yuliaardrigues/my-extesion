import * as vscode from 'vscode';
import { randomBytes } from 'crypto';

type Fase = 'parado' | 'foco' | 'descanso';

interface Estado {
  fase: Fase;
  restante: number;
  total: number;
  pausado: boolean;
  longo: boolean;
  ciclo: number; // xícaras desde o último descanso longo
  xicaras: number; // xícaras de hoje
}

const fmt = (seg: number) => {
  const m = Math.floor(seg / 60).toString().padStart(2, '0');
  const s = (seg % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
};

class Cafe implements vscode.WebviewViewProvider {
  private view?: vscode.WebviewView;
  private item: vscode.StatusBarItem;
  private timer?: ReturnType<typeof setInterval>;
  private e: Estado = {
    fase: 'parado', restante: 0, total: 0,
    pausado: false, longo: false, ciclo: 0, xicaras: 0,
  };

  constructor(private ctx: vscode.ExtensionContext) {
    this.item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
    this.item.command = 'cafe.iniciar';
    ctx.subscriptions.push(this.item, { dispose: () => this.parar() });
    this.e.xicaras = this.lerXicaras();
    ctx.subscriptions.push(
      vscode.workspace.onDidChangeConfiguration((ev) => {
        if (ev.affectsConfiguration('cafe')) {
          this.desenhar();
        }
      })
    );
    this.desenhar();
  }

  // ---------- configurações e contador do dia ----------
  private cfg<T>(chave: string, padrao: T): T {
    return vscode.workspace.getConfiguration('cafe').get<T>(chave, padrao);
  }

  private async salvarConfig(chave: string, valor: number) {
    const validas = [
      'minutosFoco',
      'minutosDescanso',
      'minutosDescansoLongo',
      'ciclosParaDescansoLongo',
    ];
    let v = Number(valor);
    if (!validas.includes(chave) || !(v > 0) || v > 600) {
      return;
    }
    if (chave === 'ciclosParaDescansoLongo') {
      v = Math.max(1, Math.round(v));
    }
    await vscode.workspace
      .getConfiguration('cafe')
      .update(chave, v, vscode.ConfigurationTarget.Global);
  }

  private hoje() {
    return new Date().toLocaleDateString('sv-SE'); // AAAA-MM-DD (data local)
  }

  private lerXicaras(): number {
    const s = this.ctx.globalState.get<{ dia: string; n: number }>('cafe.xicaras');
    return s && s.dia === this.hoje() ? s.n : 0;
  }

  private somarXicara() {
    this.e.xicaras = this.lerXicaras() + 1;
    this.ctx.globalState.update('cafe.xicaras', { dia: this.hoje(), n: this.e.xicaras });
  }

  // ---------- controle do timer ----------
  private parar() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  private iniciar(fase: 'foco' | 'descanso', longo = false) {
    const min =
      fase === 'foco'
        ? this.cfg('minutosFoco', 25)
        : longo
        ? this.cfg('minutosDescansoLongo', 15)
        : this.cfg('minutosDescanso', 5);
    const total = Math.max(1, Math.round(min * 60));
    this.e = { ...this.e, fase, longo, pausado: false, total, restante: total };
    this.parar();
    this.timer = setInterval(() => this.tick(), 1000);
    this.desenhar();
  }

  private tick() {
    if (this.e.pausado) {
      return;
    }
    this.e.restante--;
    if (this.e.restante > 0) {
      this.desenhar();
    } else if (this.e.fase === 'foco') {
      this.xicaraSecou();
    } else {
      this.descansoAcabou();
    }
  }

  private xicaraSecou() {
    this.somarXicara();
    this.e.ciclo++;
    const cada = Math.max(1, this.cfg('ciclosParaDescansoLongo', 2));
    const longo = this.e.ciclo >= cada;
    if (longo) {
      this.e.ciclo = 0;
    }
    this.iniciar('descanso', longo);
    this.alertar(
      longo
        ? `🫗 A xícara secou! Você já tomou ${cada} xícaras: hora do descanso LONGO.`
        : '🫗 A xícara secou! Hora do descanso.'
    );
  }

  private descansoAcabou() {
    this.parar();
    this.e.fase = 'parado';
    this.desenhar();
    this.view?.webview.postMessage({ tipo: 'som' });
    vscode.window
      .showInformationMessage('☕ O descanso acabou! Encher a xícara de novo?', 'Sim')
      .then((r) => {
        if (r === 'Sim') {
          this.iniciar('foco');
        }
      });
  }

  private alertar(msg: string) {
    this.item.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
    setTimeout(() => (this.item.backgroundColor = undefined), 8000);

    if (this.cfg('som', true)) {
      this.view?.webview.postMessage({ tipo: 'som' });
    }

    if (this.cfg('alertaModal', true)) {
      vscode.window.showWarningMessage(msg, { modal: true }, 'Beleza, vou descansar');
    } else {
      vscode.window.showWarningMessage(msg);
    }
  }

  alternar() {
    if (this.e.fase === 'parado') {
      this.iniciar('foco');
    } else {
      this.pausar();
    }
  }

  pausar() {
    if (this.e.fase !== 'parado') {
      this.e.pausado = !this.e.pausado;
      this.desenhar();
    }
  }

  reiniciar() {
    this.parar();
    this.e = { ...this.e, fase: 'parado', pausado: false, ciclo: 0 };
    this.desenhar();
  }

  // ---------- barra de status + painel ----------
  private desenhar() {
    const { fase, restante, total, pausado, longo, xicaras } = this.e;
    const pausa = pausado ? ' ⏸' : '';
    if (fase === 'parado') {
      this.item.text = '☕ Pomodoro Café';
      this.item.tooltip = `Clique para começar o foco. Xícaras hoje: ${xicaras}`;
    } else if (fase === 'foco') {
      const n = Math.ceil((restante / total) * 5);
      this.item.text = `☕ ${'▰'.repeat(n)}${'▱'.repeat(5 - n)} ${fmt(restante)}${pausa}`;
      this.item.tooltip = `Foco: a xícara está esvaziando. Xícaras hoje: ${xicaras}`;
    } else {
      this.item.text = `🫗 ${longo ? 'Descanso longo' : 'Descanso'} ${fmt(restante)}${pausa}`;
      this.item.tooltip = `A xícara secou! Xícaras hoje: ${xicaras}`;
    }
    this.item.show();
    this.view?.webview.postMessage({
      tipo: 'estado',
      estado: this.e,
      config: {
        foco: this.cfg('minutosFoco', 25),
        descanso: this.cfg('minutosDescanso', 5),
        longo: this.cfg('minutosDescansoLongo', 15),
        ciclos: Math.max(1, this.cfg('ciclosParaDescansoLongo', 2)),
      },
    });
  }

  resolveWebviewView(view: vscode.WebviewView) {
    this.view = view;
    view.webview.options = { enableScripts: true };
    view.webview.html = this.html();
    view.webview.onDidReceiveMessage((m) => {
      if (m.tipo === 'alternar') {
        this.alternar();
      } else if (m.tipo === 'reiniciar') {
        this.reiniciar();
      } else if (m.tipo === 'config') {
        this.salvarConfig(m.chave, m.valor);
      } else if (m.tipo === 'pronto') {
        this.desenhar();
      }
    });
    view.onDidDispose(() => (this.view = undefined));
  }

  private html(): string {
    const nonce = randomBytes(16).toString('base64');
    return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  :root { --cream:#f4eadb; --coffee:#7a4b32; --coffee-dark:#4b3023; --terracotta:#b86f52; }
  * { box-sizing:border-box; }
  body {
    min-width:0; margin:0; min-height:100vh; padding:18px 14px;
    display:flex; flex-direction:column; align-items:center;
    font-family:var(--vscode-font-family); color:var(--vscode-foreground);
    background:radial-gradient(circle at 50% 18%, rgba(184,111,82,.12), transparent 38%);
  }
  .topline { width:100%; display:flex; align-items:center; justify-content:space-between; margin-bottom:8px; }
  .brand { display:flex; align-items:center; gap:8px; font-family:Georgia,serif; font-size:15px; font-weight:700; }
  .brand-mark { width:28px; height:28px; display:grid; place-items:center; border-radius:50%;
                background:var(--coffee); color:#fff8eb; font-size:15px; box-shadow:0 4px 12px rgba(75,48,35,.18); }
  .modo { border:1px solid color-mix(in srgb, var(--vscode-foreground) 14%, transparent);
          border-radius:999px; padding:5px 9px; font-size:10px; letter-spacing:.08em; opacity:.75; text-transform:uppercase; }
  .card { width:100%; max-width:280px; display:flex; flex-direction:column; align-items:center; }
  .cup-wrap { position:relative; width:min(210px,78vw); height:218px; display:grid; place-items:center; }
  svg { width:100%; height:100%; overflow:visible; }
  #cafe { transform-box:fill-box; transform-origin:bottom; transition:transform 1s linear; }
  #vapor { transition:opacity .6s; }
  .fumaca { fill:none; stroke:var(--cream); stroke-width:3.5; stroke-linecap:round; opacity:.65;
            animation:sobe 3s ease-in-out infinite; }
  .f2 { animation-delay:.8s; } .f3 { animation-delay:1.6s; }
  @keyframes sobe { 0%{transform:translateY(8px);opacity:0} 50%{opacity:.7} 100%{transform:translateY(-12px);opacity:0} }
  .timer { margin-top:-4px; font-family:Georgia,'Times New Roman',serif; font-size:56px; line-height:1;
           font-weight:700; letter-spacing:-3px; font-variant-numeric:tabular-nums; color:var(--coffee); }
  body.vscode-dark .timer { color:var(--cream); }
  #fase { min-height:20px; margin-top:9px; font-size:12px; letter-spacing:.02em; opacity:.72; text-align:center; }
  .progress { width:100%; height:4px; margin:15px 0 11px; border-radius:99px; overflow:hidden;
              background:color-mix(in srgb, var(--vscode-foreground) 10%, transparent); }
  #barra { width:100%; height:100%; border-radius:99px; background:var(--terracotta); transition:width 1s linear; }
  #xicaras { font-size:11px; opacity:.62; margin-bottom:14px; }
  .botoes { width:100%; display:grid; grid-template-columns:1fr 44px; gap:8px; }
  button { height:44px; border:none; border-radius:12px; cursor:pointer; font-family:inherit; font-weight:700; }
  #principal { background:var(--coffee); color:#fffaf2; box-shadow:0 8px 18px rgba(75,48,35,.16); }
  #principal:hover { background:var(--coffee-dark); }
  #reiniciar { background:color-mix(in srgb, var(--vscode-foreground) 8%, transparent);
               color:var(--vscode-foreground); font-size:18px; }
  #reiniciar:hover { background:color-mix(in srgb, var(--vscode-foreground) 14%, transparent); }
  #dica { width:100%; min-height:14px; margin-top:10px; font-size:10px; opacity:.48; text-align:center; }
  .config { width:100%; margin-top:16px; padding-top:14px; display:grid; gap:8px;
            border-top:1px solid color-mix(in srgb, var(--vscode-foreground) 12%, transparent); }
  .config-titulo { font-size:10px; letter-spacing:.08em; text-transform:uppercase; opacity:.6; }
  .config label { display:flex; align-items:center; justify-content:space-between; gap:8px; font-size:12px; }
  .config input { width:64px; padding:4px 6px; border-radius:8px; text-align:center;
                  background:var(--vscode-input-background); color:var(--vscode-input-foreground);
                  border:1px solid var(--vscode-input-border, color-mix(in srgb, var(--vscode-foreground) 18%, transparent)); }
  .config input:focus { outline:1px solid var(--terracotta); }
</style>
</head>
<body>
  <div class="topline">
    <div class="brand"><span class="brand-mark">☕</span><span>Pomodoro Café</span></div>
    <div class="modo" id="modo">Concentração</div>
  </div>
  <div class="card">
    <div class="cup-wrap">
      <svg viewBox="0 0 200 220" aria-label="Xícara de café">
        <defs>
          <clipPath id="corpo"><path d="M40 70 H150 V140 Q150 185 105 185 H85 Q40 185 40 140 Z"/></clipPath>
        </defs>
        <ellipse cx="95" cy="196" rx="78" ry="8" fill="#8d6e63" opacity=".22"/>
        <g clip-path="url(#corpo)">
          <rect x="40" y="70" width="110" height="115" fill="#f8f1e7" opacity=".96"/>
          <ellipse id="borra" cx="95" cy="180" rx="38" ry="5" fill="#6d4c41" opacity=".35"/>
          <rect id="cafe" x="40" y="78" width="110" height="107" fill="#6f4e37"/>
        </g>
        <path d="M40 70 H150 V140 Q150 185 105 185 H85 Q40 185 40 140 Z" fill="none" stroke="#c6b49f" stroke-width="4" stroke-linejoin="round"/>
        <path d="M150 90 H165 Q187 90 187 112 Q187 135 165 135 H148" fill="none" stroke="#c6b49f" stroke-width="4" stroke-linecap="round"/>
        <g id="vapor">
          <path class="fumaca" d="M75 55 Q68 45 75 35 Q82 25 75 15"/>
          <path class="fumaca f2" d="M95 55 Q88 45 95 35 Q102 25 95 15"/>
          <path class="fumaca f3" d="M115 55 Q108 45 115 35 Q122 25 115 15"/>
        </g>
      </svg>
    </div>
    <div class="timer" id="tempo">25:00</div>
    <div id="fase">Sua próxima pausa começa aqui</div>
    <div class="progress"><div id="barra"></div></div>
    <div id="xicaras">☕ 0 xícaras hoje</div>
    <div class="botoes">
      <button id="principal">Começar foco</button>
      <button id="reiniciar" title="Reiniciar" aria-label="Reiniciar">↻</button>
    </div>
    <div id="dica"></div>
    <div class="config">
      <div class="config-titulo">Ajustar tempos</div>
      <label>Foco (min) <input id="cFoco" type="number" min="0.1" step="any"></label>
      <label>Descanso (min) <input id="cDescanso" type="number" min="0.1" step="any"></label>
      <label>Descanso longo (min) <input id="cLongo" type="number" min="0.1" step="any"></label>
      <label>Xícaras até o descanso longo <input id="cCiclos" type="number" min="1" step="1"></label>
    </div>
  </div>
<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  const $ = function (id) { return document.getElementById(id); };
  let audio;

  function fmt(s) {
    return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
  }

  function beep() {
    try {
      audio = audio || new AudioContext();
      audio.resume();
      [0, 0.3, 0.6].forEach(function (d) {
        const o = audio.createOscillator();
        const g = audio.createGain();
        o.frequency.value = 880;
        o.connect(g); g.connect(audio.destination);
        const t = audio.currentTime + d;
        g.gain.setValueAtTime(0.15, t);
        g.gain.exponentialRampToValueAtTime(0.001, t + 0.25);
        o.start(t); o.stop(t + 0.25);
      });
    } catch (e) {}
  }

  function setar(id, v) {
    if (document.activeElement !== $(id)) { $(id).value = v; }
  }

  function ligar(id, chave) {
    $(id).onchange = function () {
      const v = parseFloat($(id).value);
      if (v > 0) { vscode.postMessage({ tipo: 'config', chave: chave, valor: v }); }
    };
  }

  function render(e, c) {
    const nivel = e.fase === 'foco' ? e.restante / e.total : (e.fase === 'parado' ? 1 : 0);
    $('cafe').style.transform = 'scaleY(' + nivel + ')';
    $('borra').style.opacity = e.fase === 'descanso' ? 0.6 : 0.35;
    $('vapor').style.opacity = (e.fase === 'foco' && !e.pausado && nivel > 0.15) ? 1 : 0;
    const focoSeg = c ? Math.round(c.foco * 60) : 25 * 60;
    $('tempo').textContent = e.fase === 'parado' ? fmt(focoSeg) : fmt(e.restante);
    const progresso = e.fase === 'parado' ? 0 : (1 - (e.restante / e.total)) * 100;
    $('barra').style.width = progresso + '%';
    $('modo').textContent =
      e.fase === 'descanso' ? (e.longo ? 'Descanso longo' : 'Descanso')
      : e.fase === 'foco' ? 'Concentração' : 'Pronto';
    $('fase').textContent =
      e.fase === 'parado' ? 'Sua próxima pausa começa aqui'
      : e.fase === 'foco' ? (e.pausado ? 'Momento suspenso' : 'Mantenha o foco')
      : (e.longo ? 'Descanse por mais tempo' : 'Respire e alongue-se') + (e.pausado ? ' · pausado' : '');
    $('xicaras').textContent = '☕ ' + e.xicaras + (e.xicaras === 1 ? ' xícara hoje' : ' xícaras hoje');
    $('principal').textContent =
      e.fase === 'parado' ? 'Começar foco' : (e.pausado ? 'Continuar' : 'Pausar');
    $('dica').textContent = e.fase === 'parado'
      ? 'Uma tarefa · uma xícara · um intervalo'
      : e.fase === 'foco'
        ? (c ? 'Xícara ' + Math.min(e.ciclo + 1, c.ciclos) + ' de ' + c.ciclos + ' até o descanso longo' : '')
        : 'Aproveite este intervalo';
    if (c) {
      setar('cFoco', c.foco);
      setar('cDescanso', c.descanso);
      setar('cLongo', c.longo);
      setar('cCiclos', c.ciclos);
    }
  }

  $('principal').onclick = function () {
    audio = audio || new AudioContext(); // clique do usuário libera o som
    audio.resume();
    vscode.postMessage({ tipo: 'alternar' });
  };
  $('reiniciar').onclick = function () { vscode.postMessage({ tipo: 'reiniciar' }); };

  ligar('cFoco', 'minutosFoco');
  ligar('cDescanso', 'minutosDescanso');
  ligar('cLongo', 'minutosDescansoLongo');
  ligar('cCiclos', 'ciclosParaDescansoLongo');

  window.addEventListener('message', function (ev) {
    const m = ev.data;
    if (m.tipo === 'estado') { render(m.estado, m.config); }
    if (m.tipo === 'som') { beep(); }
  });
  vscode.postMessage({ tipo: 'pronto' });
</script>
</body>
</html>`;
  }
}

export function activate(context: vscode.ExtensionContext) {
  const cafe = new Cafe(context);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('cafe.painel', cafe, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.commands.registerCommand('cafe.iniciar', () => cafe.alternar()),
    vscode.commands.registerCommand('cafe.pausar', () => cafe.pausar()),
    vscode.commands.registerCommand('cafe.reiniciar', () => cafe.reiniciar())
  );
}

export function deactivate() {}