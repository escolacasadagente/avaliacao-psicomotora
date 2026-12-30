// Testes de regressão no navegador, com dados inventados. Rodar: npm install && npm test
'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path'), http = require('http');
const { chromium } = require('playwright');

const RAIZ = path.join(__dirname, '..');
const KEY = 'ipc-psicomotor-v1';
const TIPOS = { '.html': 'text/html', '.js': 'text/javascript', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
let navegador, servidor, URL_APP;

before(async () => {
  servidor = http.createServer((q, r) => {
    const rel = decodeURIComponent(q.url.split('?')[0]).replace(/\/$/, '/index.html');
    const arq = path.join(RAIZ, rel);
    if (!fs.existsSync(arq)) { r.statusCode = 404; r.end(); return; }
    r.setHeader('content-type', TIPOS[path.extname(arq)] || 'application/octet-stream');
    r.end(fs.readFileSync(arq));
  });
  await new Promise((ok) => servidor.listen(0, '127.0.0.1', ok));
  URL_APP = `http://127.0.0.1:${servidor.address().port}/`;
  navegador = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
});
after(async () => { await navegador?.close(); servidor?.close(); });

const crianca = (id, nome) => ({ id, nome, nasc: '2021-03-10', turma: 'Infantil V', periodo: 'Manhã', ano: '2026', foto: '', acomp: { sel: {}, txt: {}, proximo: '' } });
const registro = (status) => ({ status, gerais: { resposta: { v: 4, o: '' } }, espaco: {}, txt: {}, analise: { pot: [], atn: [], int: [], adq: [], nov: [], txt: {} } });
const sessao = (id, criancas, registros = {}) => ({ id, data: '2026-12-10', turma: 'Infantil V', modalidade: 'individual', criancas, registros });
const base = (sessoes = []) => ({ v: 1, criancas: [crianca('A1', 'Ana Teste'), crianca('A2', 'Bia Teste')], sessoes, planos: [], cartoes: [], config: { profissional: '', anoLetivo: '2026', musica: {} } });
const copia = (dados) => ({ name: 'copia.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ app: 'investigacao-psicomotora', criadoEm: '2026-12-01T10:00:00Z', dados })) });

async function abrir(t, dados, hash = '', opcoes = {}) {
  const ctx = await navegador.newContext({ serviceWorkers: 'block', ...opcoes });
  t.after(() => ctx.close());
  ctx.setDefaultTimeout(8000);
  const pedidos = [], erros = [];
  await ctx.route((u) => u.hostname !== '127.0.0.1', (r) => { pedidos.push(r.request().url()); return r.abort(); });
  await ctx.addInitScript(([k, v]) => {
    if (localStorage.getItem('semeado')) return;
    localStorage.setItem('semeado', '1'); localStorage.setItem('ipc-aviso-v1', '1');
    if (v) localStorage.setItem(k, v);
  }, [KEY, typeof dados === 'string' ? dados : dados && JSON.stringify(dados)]);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => erros.push(e.message));
  p.on('dialog', (d) => d.accept());
  await p.goto(URL_APP + hash);
  return { p, ctx, pedidos, erros };
}
const gravado = (p) => p.evaluate((k) => JSON.parse(localStorage.getItem(k)), KEY);

test('toque duplo no nome cria uma avaliação só', async (t) => {
  const { p } = await abrir(t, base(), '#nova');
  await p.evaluate(() => { const b = document.querySelector('[data-act=rapidaCriar]'); b.click(); b.click(); });
  await p.waitForSelector('.linha-rapida');
  assert.equal((await gravado(p)).sessoes.length, 1);
});

test('depois de concluir, a mesma criança pode ter uma nova avaliação no mesmo dia', async (t) => {
  const { p } = await abrir(t, base(), '#nova');
  await p.click('[data-c=A1]'); await p.click('[data-act=concluirRapida]');
  await p.waitForSelector('#texto-relatorio');
  await p.goto(URL_APP + '#nova'); await p.click('[data-act=rapidaCriar][data-c=A1]');
  await p.waitForSelector('.linha-rapida');
  assert.equal((await gravado(p)).sessoes.length, 2);
});

test('editar o relatório da 2ª criança de um grupo grava na 2ª criança', async (t) => {
  const { p } = await abrir(t, base([sessao('S1', ['A1', 'A2'], { A2: registro('finalizada') })]), '#relatorio/S1/A2');
  await p.click('text=Editar respostas');
  await p.click('.linha-rapida .num >> nth=0');
  assert.equal(await p.textContent('main h2 >> nth=0'), 'Bia Teste');
  const r = (await gravado(p)).sessoes[0].registros;
  assert.equal(r.A2.gerais.resposta.v, 0);
  assert.equal(r.A1?.gerais?.resposta, undefined);
});

test('a síntese abre a partir da própria avaliação e do relatório', async (t) => {
  const { p } = await abrir(t, base([sessao('S1', ['A1'], { A1: registro('finalizada') })]), '#sessao/S1');
  await p.click('[data-act=abrirSintese]');
  await p.waitForSelector('text=Síntese: Ana Teste');
  await p.click('text=Ver relatório');
  await p.click('text=Completar análise e próxima data');
  await p.waitForSelector('text=Síntese: Ana Teste');
});

test('dados ilegíveis não são sobrescritos sozinhos, mas uma cópia consegue restaurar', async (t) => {
  const { p } = await abrir(t, '{corrompido', '#config');
  await p.fill('[name=prof]', 'X'); await p.click('text=Salvar configurações');
  assert.equal(await p.evaluate((k) => localStorage.getItem(k), KEY), '{corrompido');
  await p.setInputFiles('[data-set=restaurar]', copia(base()));
  await p.waitForSelector('text=Cópia restaurada');
  assert.equal((await gravado(p)).criancas.length, 2);
});

test('cópia danificada é recusada e não altera nada', async (t) => {
  for (const ruim of [{ criancas: null }, {}, [], { criancas: [], sessoes: [{ id: 'x' }] }, { criancas: [null], sessoes: [] }]) {
    const { p } = await abrir(t, base(), '#config');
    await p.setInputFiles('[data-set=restaurar]', copia(ruim));
    await p.waitForSelector('text=Nada foi alterado');
    assert.equal((await gravado(p)).criancas.length, 2);
  }
});

test('cópia com foto ou link malicioso não executa código', async (t) => {
  const d = base(); d.criancas[0].foto = 'x" onerror="window.invadido=1'; d.config.musica['we-will-rock-you'] = 'javascript:alert(1)';
  const { p } = await abrir(t, d, '#criancas');
  assert.equal(await p.evaluate(() => window.invadido), undefined);
  await p.goto(URL_APP + '#atividades/we-will-rock-you');
  assert.equal(await p.locator('a[href^="javascript:"]').count(), 0);
});

test('duas abas abertas: gravar em uma não apaga o que foi feito na outra', async (t) => {
  const { p, ctx } = await abrir(t, base(), '#criancas');
  const p2 = await ctx.newPage(); await p2.goto(URL_APP + '#config');
  await p.fill('[name=nome]', 'Caio Teste'); await p.fill('[name=nasc]', '2021-01-01'); await p.fill('[name=turma]', 'X');
  await p.click('form button[type=submit]');
  await p2.waitForFunction(() => DB.criancas.length === 3);
  await p2.fill('[name=prof]', 'Prof'); await p2.click('text=Salvar configurações');
  assert.equal((await gravado(p2)).criancas.length, 3);
});

test('a busca filtra enquanto se digita, sem perder o cadastro em preenchimento', async (t) => {
  const { p } = await abrir(t, base(), '#criancas');
  await p.fill('[name=nome]', 'Meio digitado');
  await p.locator('[data-busca-cr]').pressSequentially('bia');
  assert.equal(await p.locator('.crianca-linha:visible').count(), 1);
  assert.equal(await p.inputValue('[name=nome]'), 'Meio digitado');
});

test('responder pelo teclado mantém o foco no mesmo botão', async (t) => {
  const { p } = await abrir(t, base([sessao('S1', ['A1'])]), '#rapida/S1');
  await p.focus('.num >> nth=1'); await p.keyboard.press('Enter');
  assert.deepEqual(await p.evaluate(() => [document.activeElement.className.includes('sel'), document.activeElement.dataset.v]), [true, '1']);
});

test('datas impossíveis ou futuras são recusadas', async (t) => {
  const { p } = await abrir(t, base(), '#criancas');
  assert.deepEqual(await p.evaluate(() => ['45/99/2020', '31/02/2021', '2021-02-30', '5/3/21', '29/02/2020'].map(parseData)), ['', '', '', '2021-03-05', '2020-02-29']);
  await p.fill('[name=nome]', 'Futura'); await p.fill('[name=nasc]', '2099-01-01'); await p.fill('[name=turma]', 'X');
  await p.click('form button[type=submit]');
  assert.equal((await gravado(p)).criancas.length, 2);
});

test('abrir o app não baixa a biblioteca de planilhas; sem internet, a importação avisa', async (t) => {
  const { p, pedidos } = await abrir(t, base(), '#criancas');
  assert.equal(pedidos.filter((u) => u.includes('sheetjs')).length, 0);
  await p.setInputFiles('[data-set=importar]', { name: 'a.csv', mimeType: 'text/csv', buffer: Buffer.from('Nome,Nascimento,Turma\n') });
  await p.waitForSelector('text=é preciso internet');
});

test('lembrete de cópia aparece com avaliações e some depois de baixar', async (t) => {
  const { p } = await abrir(t, base([sessao('S1', ['A1'])]));
  const [arquivo] = await Promise.all([p.waitForEvent('download'), p.click('text=Baixar cópia agora')]);
  assert.match(arquivo.suggestedFilename(), /^Copia_/);
  await p.waitForSelector('text=Baixar cópia agora', { state: 'detached' });
});

test('dados ilegíveis: baixar entrega o conteúdo original e não conta como cópia', async (t) => {
  const { p } = await abrir(t, '{corrompido', '#config');
  const [arquivo] = await Promise.all([p.waitForEvent('download'), p.click('[data-act=exportar]')]);
  assert.equal(fs.readFileSync(await arquivo.path(), 'utf8'), '{corrompido');
  assert.equal(await p.evaluate(() => localStorage.getItem('ipc-copia-v1')), null);
});

test('baixar cópia não apaga o que está sendo digitado em Configurações', async (t) => {
  const { p } = await abrir(t, base(), '#config');
  await p.fill('[name=prof]', 'Ainda não salvo');
  await Promise.all([p.waitForEvent('download'), p.click('[data-act=exportar]')]);
  assert.equal(await p.inputValue('[name=prof]'), 'Ainda não salvo');
});

test('digitar a data da avaliação pelo teclado grava a data digitada', async (t) => {
  const { p } = await abrir(t, base([sessao('S1', ['A1'])]), '#sessao/S1', { locale: 'pt-BR' });
  await p.focus('[data-set=dataSessao]');
  await p.keyboard.type('05112025'); // ordem do campo: dia, mês, ano
  const campo = await p.inputValue('[data-set=dataSessao]');
  assert.match(campo, /^2025-(11-05|05-11)$/);
  assert.equal((await gravado(p)).sessoes[0].data, campo);
});

test('criança avaliada em outra aba não pode ser removida pela tela antiga', async (t) => {
  const { p, ctx } = await abrir(t, base(), '#criancas');
  const p2 = await ctx.newPage(); await p2.goto(URL_APP + '#nova');
  await p2.click('[data-act=rapidaCriar][data-c=A1]'); await p2.waitForSelector('.linha-rapida');
  await p.waitForFunction(() => DB.sessoes.length === 1);
  await p.click('[data-act=removerCrianca][data-c=A1]');
  assert.equal((await gravado(p)).criancas.length, 2);
});

test('id malicioso em uma cópia é recusado; registro incompleto é completado', async (t) => {
  const mau = base(); mau.criancas[0].id = 'z"><img src=x onerror=window.invadido=1>';
  const { p } = await abrir(t, base(), '#config');
  await p.setInputFiles('[data-set=restaurar]', copia(mau));
  await p.waitForSelector('text=Nada foi alterado');
  const id = 'z"><img src=x onerror=window.invadido=1>';
  for (const s of [sessao('S1', [id]), sessao('S1', ['A1'], { [id]: {} })]) assert.equal(await p.evaluate((d) => normalizar(d), base([s])), null);
  await p.setInputFiles('[data-set=restaurar]', copia(base([sessao('S1', ['A1'], { A1: {} })])));
  await p.waitForSelector('text=Cópia restaurada');
  await p.goto(URL_APP + '#inicio');
  await p.waitForSelector('text=Avaliar uma criança');
});

test('outra aba grava dados corrompidos: esta aba mantém os seus', async (t) => {
  const { p, ctx } = await abrir(t, base(), '#inicio');
  const p2 = await ctx.newPage(); await p2.goto(URL_APP);
  await p2.evaluate((k) => localStorage.setItem(k, '{ruim'), KEY);
  await p.waitForSelector('text=Outra aba gravou dados ilegíveis');
  assert.equal(await p.evaluate(() => DB.criancas.length), 2);
});

test('sem espaço para gravar, nenhuma avaliação fantasma é aberta', async (t) => {
  const { p } = await abrir(t, base(), '#nova');
  await p.evaluate(() => { Storage.prototype.setItem = () => { throw new Error('cheio'); }; });
  for (let i = 0; i < 2; i++) await p.click('[data-act=rapidaCriar][data-c=A1]');
  assert.equal(await p.evaluate(() => location.hash + DB.sessoes.length), '#nova0');
});

// O app usa a versão 0.20.3 (CDN); aqui vai a do npm, só para gerar e ler o arquivo de teste.
test('importar planilha: dia e mês do nascimento não se invertem (Excel, Excel 1904, texto e CSV)', async (t) => {
  const X = require('xlsx');
  const linhas = [['Nome completo', 'Data de nascimento', 'Turma'], ['Caio Teste', { t: 'n', v: 44260, z: 'm/d/yy' }, 'V'], [], ['Dora Teste', '05/03/2021', 'V'], ['Eva Teste', { t: 'n', v: 44260, z: 'dd/mm/yyyy' }, 'V'], ['Erro Teste', '31/02/2021', 'V'], ['Ano Teste', 2021, 'V'], ['Hora Teste', '2021-03-05 00:00:00', 'V']];
  const xlsx = (em1904) => {
    const ws = X.utils.aoa_to_sheet(linhas.map((l) => l.map((c) => (em1904 && c.v ? { ...c, v: c.v - 1462 } : c))));
    return X.write({ SheetNames: ['a'], Sheets: { a: ws }, Workbook: { WBProps: { date1904: em1904 } } }, { type: 'buffer', bookType: 'xlsx' });
  };
  const csv = Buffer.from('Nome,Nascimento,Turma\nCaio Teste,05/03/2021,V\nDora Teste,5/3/21,V\nEva Teste,2021-03-05,V\nErro Teste,31/02/2021,V\nAno Teste,2021,V\nHora Teste,2021-03-05 00:00:00,V\n');
  for (const [name, buffer] of [['a.xlsx', xlsx(false)], ['b.xlsx', xlsx(true)], ['c.csv', csv]]) {
    const { p } = await abrir(t, base(), '#criancas');
    await p.addScriptTag({ path: require.resolve('xlsx/dist/xlsx.full.min.js') });
    await p.setInputFiles('[data-set=importar]', { name, mimeType: 'application/octet-stream', buffer });
    await p.waitForSelector('text=Prévia da importação');
    assert.deepEqual(await p.evaluate(() => S.imp.itens.map((i) => i.o.nasc)), ['2021-03-05', '2021-03-05', '2021-03-05', '', '', '2021-03-05'], name);
  }
});

const TELAS = ['inicio', 'nova', 'criancas', 'rapida/S1/A1', 'relatorios', 'relatorio/S1/A1', 'sessao/S1', 'mais', 'atividades', 'atividades/we-will-rock-you', 'planos', 'calendario', 'turma', 'evolucao', 'avaliacoes', 'cartoes', 'config'];
for (const [nome, viewport] of [['celular', { width: 360, height: 740 }], ['tablet', { width: 820, height: 1180 }], ['computador', { width: 1366, height: 768 }]]) {
  test(`todas as telas no ${nome}: sem erro, sem rolagem lateral e sem falha grave de acessibilidade`, async (t) => {
    const d = base([sessao('S1', ['A1', 'A2'], { A1: registro('finalizada') })]);
    d.criancas[1].nome = 'Maria Eduarda Aparecida dos Santos Albuquerque de Vasconcelos Figueiredo Teste';
    const { p, erros } = await abrir(t, d, '', { viewport });
    await p.addScriptTag({ path: require.resolve('axe-core') });
    const falhas = [];
    for (const tela of TELAS) {
      await p.evaluate((h) => { location.hash = h; }, tela); await p.waitForTimeout(60);
      const sobra = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      if (sobra > 0) falhas.push(`${tela}: rolagem lateral de ${sobra}px`);
      const v = await p.evaluate(() => axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] }));
      v.violations.forEach((x) => falhas.push(`${tela}: ${x.id} (${x.nodes.length}) ${x.nodes[0].html.slice(0, 110)}`));
    }
    assert.deepEqual(erros, []);
    assert.deepEqual(falhas, []);
  });
}
