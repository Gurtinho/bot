import { createHash } from 'node:crypto';
import { cortar } from './texto.js';
import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, Client, EmbedBuilder, GatewayIntentBits,
  type ButtonInteraction, type Message, PermissionFlagsBits, REST, Routes, SlashCommandBuilder, type TextBasedChannel,
} from 'discord.js';
import { type Canais, carregarCanais, salvarCanais } from './canais.js';
import { INTERVALO_MIN } from './config.js';
import { ehPdf, iaAtiva, resumir } from './ia.js';
import { aprender, aprenderAtivo, TEMAS } from './aprender.js';
import { consumirAviso, rodapeIA } from './cota.js';
import { analisarImpacto, impactoAtivo } from './impacto.js';
import { acompanhavel, codigo, type Item, mudar, pendentes, registrarAviso, type Situacao, situacaoDe, textoSituacao } from './acompanhamento.js';
import { atualizarBase, faltamNaBase } from './base.js';
import { entregar, naFila } from './fila.js';
import { coletar, juntar, novos } from './monitor.js';
import { atualizarPrazos, lembrar, montarLista, proximos, semLeitura } from './prazos.js';
import { perguntar } from './perguntar.js';
import { explicarRejeicao } from './rejeicao.js';
import { avaliarSaude, comProblema } from './saude.js';
import { ler as lerSefaz, mudancas as mudancasSefaz, PORTAIS as PORTAIS_SEFAZ, type Mudancas } from './sources/sefaz.js';
import type { Alerta } from './types.js';

const { DISCORD_TOKEN, CHANNEL_ID, GUILD_ID, ADMIN_ID } = process.env;
if (!DISCORD_TOKEN) throw new Error('Defina DISCORD_TOKEN no .env');

const client = new Client({ intents: [GatewayIntentBits.Guilds] });

const hash = (id: string) => createHash('sha1').update(id).digest('hex').slice(0, 12);

/** Uma linha fixa dizendo o que é cada tipo de publicação (vale mesmo sem IA e para XSD/planilhas). */
const O_QUE_E: [RegExp, string][] = [
  [/Schemas/, '🧱 Muda a estrutura do XML: dev atualiza os XSD e o teste revalida a emissão.'],
  [/Tabelas/, '📋 Muda códigos/leiaute usados nas validações: conferir cadastros e regras do sistema.'],
  [/Manuais/, '📘 Manual da API atualizado: conferir se a integração continua de acordo.'],
  [/Informes/, 'ℹ️ Informe técnico: orientação ou tabela complementar às NTs.'],
  [/Notas Técnicas/, '📌 Nota técnica: muda regra ou leiaute da nota; se não acompanhar, pode rejeitar.'],
  [/RTC/, '⚖️ Reforma Tributária (IBS/CBS).'],
];
const explicacao = (a: Alerta) => (a.id.startsWith('camara:') ? '' : (O_QUE_E.find(([re]) => re.test(a.fonte))?.[1] ?? ''));

const embed = (a: Alerta, texto?: string | null, ia = false) =>
  new EmbedBuilder()
    .setColor(0x2b7a4b)
    .setAuthor({ name: a.fonte })
    .setTitle(a.titulo.slice(0, 256))
    .setDescription((texto ? texto.slice(0, 4000) : [explicacao(a), a.id.startsWith('prazo:') ? a.descricao : a.descricao ? cortar(a.descricao, 1000) : ''].filter(Boolean).join('\n\n')) || null)
    .setFooter({ text: [(a.data ?? '').replace(/^(\d{4})-(\d{2})-(\d{2}).*/, '$3/$2/$1'), ia ? rodapeIA() : ''].filter(Boolean).join('  ·  ') });

const urlOk = (u?: string): u is string => !!u && u.length <= 512;

/** Botões: baixar documento, abrir a página e pedir explicação detalhada. */
function botoes(a: Alerta) {
  const row = new ActionRowBuilder<ButtonBuilder>();
  const pdf = ehPdf(a);
  if (urlOk(a.url))
    row.addComponents(
      new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(a.url).setLabel(pdf || a.url.includes('DownloadArquivo') ? '📄 Baixar' : '🔗 Abrir'),
    );
  if (urlOk(a.pagina))
    row.addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(a.pagina).setLabel('🌐 Página'));
  if (pdf && iaAtiva())
    row.addComponents(
      new ButtonBuilder().setStyle(ButtonStyle.Primary).setCustomId(`det:${hash(a.id)}`).setLabel('🔎 Explicar em detalhe'),
    );
  if (pdf && impactoAtivo() && /RTC|Notas Técnicas/.test(a.fonte))
    row.addComponents(
      new ButtonBuilder().setStyle(ButtonStyle.Secondary).setCustomId(`imp:${hash(a.id)}`).setLabel('🧩 Impacto no sistema'),
    );
  return row.components.length ? [row] : [];
}

const BOTOES_SITUACAO: [Situacao, string][] = [['vendo', '👀 Vou ver'], ['pronto', '✅ Pronto'], ['nao_afeta', '🚫 Não afeta']];

/** Linha de acompanhamento; o botão da situação atual fica verde. */
const botoesSituacao = (cod: string, atual?: Situacao) =>
  new ActionRowBuilder<ButtonBuilder>().addComponents(
    BOTOES_SITUACAO.map(([s, rotulo]) =>
      new ButtonBuilder().setStyle(s === atual ? ButtonStyle.Success : ButtonStyle.Secondary).setCustomId(`acp:${s}:${cod}`).setLabel(rotulo),
    ),
  );

const campoSituacao = (i: Item) => (i.situacao === 'aberta' ? [] : [{ name: 'Acompanhamento', value: textoSituacao(i) }]);

const mensagem = (a: Alerta, resumo?: string | null, ia = false, item?: Item) => ({
  embeds: [embed(a, resumo, ia && !!resumo).setFields(item ? campoSituacao(item) : [])],
  components: [...botoes(a), ...(acompanhavel(a) ? [botoesSituacao(codigo(a), item?.situacao)] : [])],
});

/** Mostra a situação numa mensagem já enviada, sem mexer no resumo nem nos outros botões. */
function comSituacao(m: Message, cod: string, item: Item) {
  const outras = m.components
    .map((c) => c.toJSON() as { components?: { custom_id?: string }[] })
    .filter((c) => !c.components?.some((b) => b.custom_id?.startsWith('acp:')));
  return {
    embeds: m.embeds.slice(0, 1).map((e) => EmbedBuilder.from(e).setFields(campoSituacao(item))),
    components: [...outras, botoesSituacao(cod, item.situacao).toJSON()] as ReturnType<ActionRowBuilder<ButtonBuilder>['toJSON']>[],
  };
}

async function clicouSituacao(i: ButtonInteraction) {
  const [, nova, cod] = i.customId.split(':') as [string, Situacao, string];
  if (!i.guildId) return void i.reply({ content: 'O acompanhamento só funciona dentro de um servidor.', ephemeral: true });
  if (!(await situacaoDe(i.guildId, cod))) {
    // Nota aberta pelo /resumo, ou aviso de antes do acompanhamento existir: começa agora.
    const a = juntar(ultimaColeta).find((x) => codigo(x) === cod);
    if (!a) return void i.reply({ content: 'Ainda estou lendo os portais. Tente de novo em um minuto.', ephemeral: true });
    await registrarAviso(i.guildId, a, i.channelId, i.message.id);
  }
  const item = await mudar(i.guildId, cod, nova, i.user.id);
  if (!item) return;
  await i.update(comSituacao(i.message, cod, item));
  if (item.msg === i.message.id) return;
  // Clicou numa cópia (ex.: /resumo): atualiza também o aviso original.
  try {
    const canal = await client.channels.fetch(item.canal);
    if (canal && 'messages' in canal) {
      const original = await canal.messages.fetch(item.msg);
      await original.edit(comSituacao(original, cod, item));
    }
  } catch (e) {
    console.error('[acompanhamento]', (e as Error).message);
  }
}

const MAX_RESUMOS_POR_CICLO = 8;

const REPETIR_AVISO_MS = 12 * 60 * 60_000;
const avisosAdmin = new Map<string, number>();

/** Avisa o admin por DM (falha de envio, config.json sumido...), sem repetir o mesmo assunto por 12h. Nunca lança erro. */
async function avisarAdmin(texto: string, assunto = texto) {
  console.error('[admin]', texto);
  if (!ADMIN_ID || Date.now() - (avisosAdmin.get(assunto) ?? 0) < REPETIR_AVISO_MS) return;
  try {
    const u = await client.users.fetch(ADMIN_ID);
    await u.send(`⚠️ **Bot Reforma Tributária**\n${texto}`.slice(0, 1900));
    avisosAdmin.set(assunto, Date.now());
  } catch (e) {
    console.error('Não consegui avisar o admin:', (e as Error).message);
  }
}

/**
 * Canais de destino: config.json. Se o arquivo sumiu/está inválido, recria a partir do CHANNEL_ID do .env
 * (se houver) e avisa o admin.
 */
async function destinos(): Promise<Canais> {
  const canais = await carregarCanais();
  if (canais && Object.keys(canais).length) return canais;
  let msg = canais ? 'O `data/config.json` está vazio.' : 'O `data/config.json` sumiu ou está inválido.';
  const ch = CHANNEL_ID ? await client.channels.fetch(CHANNEL_ID).catch(() => null) : null;
  if (ch && 'guildId' in ch && ch.guildId) {
    await salvarCanais({ [ch.guildId]: ch.id });
    msg += ' Recriei a partir do `CHANNEL_ID` do .env. Use `/config canal` nos outros servidores.';
    await avisarAdmin(msg);
    return { [ch.guildId]: ch.id };
  }
  await avisarAdmin(`${msg} Também não consegui usar o CHANNEL_ID. Os avisos ficam na fila até alguém usar /config canal.`);
  return {};
}

async function enviarPara(canalId: string, a: Alerta): Promise<Message> {
  const canal = (await client.channels.fetch(canalId)) as TextBasedChannel | null;
  if (!canal || !('send' in canal)) throw new Error('canal não encontrado');
  const m = await canal.send(mensagem(a));
  // O aviso já saiu: um erro aqui não pode fazer a fila enviar de novo.
  if (m.guildId && acompanhavel(a)) await registrarAviso(m.guildId, a, canalId, m.id).catch((e) => console.error('[acompanhamento]', e.message));
  return m;
}

/** Explica cada PDF enviado (reforma primeiro) e edita a própria mensagem. Roda em segundo plano. */
async function explicar(enviados: { a: Alerta; msgs: Message[] }[]) {
  const rtc = (x: { a: Alerta }) => Number(x.a.fonte.includes('RTC'));
  const pdfs = enviados.filter(({ a }) => iaAtiva() && ehPdf(a)).sort((x, y) => rtc(y) - rtc(x));
  for (const { a, msgs } of pdfs.slice(0, MAX_RESUMOS_POR_CICLO)) {
    const resumo = await resumir(a).catch((e) => (console.error('[ia]', (e as Error).message), null));
    // Relê a situação: alguém pode ter clicado enquanto a IA escrevia.
    if (resumo) for (const m of msgs) await m.edit(mensagem(a, resumo, true, m.guildId ? await situacaoDe(m.guildId, codigo(a)) : undefined)).catch((e) => console.error('[edit]', e.message));
  }
}

let ultimaColeta: Alerta[] = [];

async function checar(): Promise<number> {
  const { primeira, todos } = await novos();
  ultimaColeta = todos;
  if (primeira) console.log('Primeira execução: estado inicial salvo, sem notificar.');
  for (const aviso of await avaliarSaude()) await avisarAdmin(aviso);

  await lembrar().catch((e) => console.error('[prazos]', e.message));
  atualizarPrazos(todos).catch((e) => console.error('[prazos]', e.message));
  atualizarBase(todos).catch((e) => console.error('[base]', e.message));

  // Entrega o que acabou de sair e o que ficou pendente de checagens anteriores.
  if (!(await naFila())) return 0;
  const canais = await destinos();
  const { enviados, falhas, vencidos } = await entregar(canais, enviarPara);
  const pendentes = await naFila();
  for (const [g, erro] of falhas)
    await avisarAdmin(`Falha ao enviar para <#${canais[g]}>: ${erro}\n${pendentes} aviso(s) na fila; tento de novo a cada checagem.`, `envio:${g}`);
  if (vencidos.length)
    await avisarAdmin(`Desisti destes avisos depois de 7 dias sem conseguir enviar:\n${vencidos.map((a) => `• ${a.titulo}${a.url ? ` — ${a.url}` : ''}`).join('\n')}`);
  if (enviados.length) console.log(`${enviados.length} alerta(s) enviado(s)`);
  explicar(enviados).catch(console.error);
  return enviados.length;
}

let emAndamento: Promise<number> | null = null;
/** Uma checagem por vez: quem chamar durante uma em andamento recebe o resultado dela. */
const verificar = () => (emAndamento ??= checar().finally(() => { emAndamento = null; }));

const SEFAZ_MIN = 5;

const botoesSefaz = () => [
  new ActionRowBuilder<ButtonBuilder>().addComponents(
    Object.entries(PORTAIS_SEFAZ).map(([doc, url]) => new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(url).setLabel(`Painel ${doc}`)),
  ),
];

function embedsSefaz(m: Mudancas) {
  const out: EmbedBuilder[] = [];
  if (m.caiu.length)
    out.push(new EmbedBuilder().setColor(0xd93025).setTitle('🔴 SEFAZ com problema')
      .setDescription(m.caiu.map((c) => `**${c.chave}** — ${c.servicos.join(', ')}`).join('\n').slice(0, 4000)));
  if (m.voltou.length)
    out.push(new EmbedBuilder().setColor(0x2b7a4b).setTitle('🟢 SEFAZ voltou')
      .setDescription(m.voltou.map((v) => `**${v.chave}** — ficou fora ~${v.minutos} min`).join('\n').slice(0, 4000)));
  return out;
}

async function verificarSefaz() {
  const embeds = embedsSefaz(await mudancasSefaz());
  if (!embeds.length) return;
  for (const id of Object.values(await destinos())) {
    try {
      const canal = (await client.channels.fetch(id)) as TextBasedChannel | null;
      if (!canal || !('send' in canal)) throw new Error('canal não encontrado');
      await canal.send({ embeds, components: botoesSefaz() });
    } catch (e) {
      await avisarAdmin(`Falha ao enviar alerta da SEFAZ para \`${id}\`: ${(e as Error).message}`);
    }
  }
}

const NOTAS = ['NF-e', 'NFC-e', 'NFS-e', 'CT-e', 'MDF-e'].map((n) => ({ name: n, value: n }));

/** Aviso enquanto o texto das notas e manuais ainda está sendo lido. */
const avisoBase = () => {
  const n = faltamNaBase();
  return n < 0 ? 'Ainda estou carregando as notas e manuais.' : n > 0 ? `Ainda falta ler ${n} documento(s); a resposta pode estar incompleta.` : '';
};

const comandos = [
  new SlashCommandBuilder()
    .setName('rejeicao')
    .setDescription('O que é uma rejeição da SEFAZ e como resolver')
    .addStringOption((o) => o.setName('codigo').setDescription('Ex.: 225').setRequired(true).setMaxLength(10))
    .addStringOption((o) => o.setName('nota').setDescription('Opcional. O mesmo código muda de sentido em cada nota').addChoices(...NOTAS.filter((n) => n.value !== 'NFS-e'))),
  new SlashCommandBuilder()
    .setName('perguntar')
    .setDescription('Pergunte qualquer coisa; respondo pelas notas técnicas e manuais, com a fonte')
    .addStringOption((o) => o.setName('pergunta').setDescription('Ex.: quando o cClassTrib passa a ser obrigatório?').setRequired(true).setMaxLength(400))
    .addStringOption((o) => o.setName('nota').setDescription('Opcional. Só um tipo de nota').addChoices(...NOTAS)),
  new SlashCommandBuilder().setName('pendentes').setDescription('Avisos que ninguém pegou ou que ainda estão em andamento').setContexts(0),
  new SlashCommandBuilder()
    .setName('prazos')
    .setDescription('Datas de homologação e produção que estão chegando')
    .addStringOption((o) =>
      o.setName('nota').setDescription('Opcional. Só um tipo de nota').addChoices(...NOTAS),
    ),
  new SlashCommandBuilder().setName('sefaz').setDescription('A SEFAZ está no ar? (NF-e e CT-e)'),
  new SlashCommandBuilder()
    .setName('aprender')
    .setDescription('Aprenda um tema da reforma e veja onde ele aparece no nosso sistema')
    .addStringOption((o) => o.setName('tema').setDescription('Ex.: split payment, cClassTrib, crédito presumido').setRequired(true).setAutocomplete(true)),
  new SlashCommandBuilder().setName('ajuda').setDescription('Mostra os comandos e como o bot funciona'),
  new SlashCommandBuilder().setName('reforma').setDescription('Últimas movimentações da reforma tributária'),
  new SlashCommandBuilder().setName('verificar').setDescription('Checa agora se saiu algo novo (sem esperar o intervalo)'),
  new SlashCommandBuilder()
    .setName('config')
    .setDescription('Configura onde este servidor recebe os alertas')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts(0)
    .addSubcommand((c) =>
      c
        .setName('canal')
        .setDescription('Define o canal de alertas deste servidor')
        .addChannelOption((o) =>
          o.setName('canal').setDescription('Canal de texto').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement).setRequired(true),
        ),
    )
    .addSubcommand((c) => c.setName('ver').setDescription('Mostra o canal configurado'))
    .addSubcommand((c) => c.setName('remover').setDescription('Para de enviar alertas neste servidor')),
  new SlashCommandBuilder()
    .setName('resumo')
    .setDescription('Explica com IA uma nota técnica (sem nada, pega a mais recente)')
    .addStringOption((o) => o.setName('nt').setDescription('Opcional. Parte do título, ex: 2025.002 v1.61').setRequired(false)),
];

client.once('clientReady', async (c) => {
  console.log(`Online como ${c.user.tag}`);
  const rest = new REST().setToken(DISCORD_TOKEN!);
  // Comandos globais (valem em qualquer servidor); limpa os de guild antigos para não duplicar.
  await rest.put(Routes.applicationCommands(c.user.id), { body: comandos.map((x) => x.toJSON()) });
  if (GUILD_ID) await rest.put(Routes.applicationGuildCommands(c.user.id, GUILD_ID), { body: [] }).catch(() => {});
  if (!(await carregarCanais())) await destinos();
  await verificar().catch(console.error);
  setInterval(() => verificar().catch(console.error), INTERVALO_MIN * 60_000);
  await verificarSefaz().catch(console.error);
  setInterval(() => verificarSefaz().catch(console.error), SEFAZ_MIN * 60_000);
});

const ajuda = () =>
  new EmbedBuilder()
    .setColor(0x2b7a4b)
    .setTitle('Bot Reforma Tributária')
    .setDescription(
      [
        'Avisa o que muda o sistema: NT, informe, schema (XML) e tabela nova de NF-e, NFC-e, NFS-e, CT-e e MDF-e.',
        '',
        '`/sefaz` — a SEFAZ está no ar? (quedas são avisadas sozinhas)',
        '`/rejeicao codigo:225` — o que é a rejeição e como resolver',
        '`/perguntar` — dúvida livre, respondida pelas notas e manuais, com a fonte',
        '`/prazos` — o que entra em teste e em produção, e quando (lembro sozinho 30, 15, 7 e 1 dia antes)',
        '`/pendentes` — o que ninguém pegou e o que está em andamento',
        '`/reforma` — situação das leis principais',
        '`/resumo` — resume a NT mais recente · `/resumo nt:2026.011` — uma NT específica',
        '`/aprender tema:split payment` — explica um tema e mostra onde ele está no nosso sistema',
        '`/verificar` — checa agora',
        '`/config canal` — escolhe o canal de alertas',
        '`/config ver` · `/config remover`',
        '',
        'Em cada aviso, marque **Vou ver**, **Pronto** ou **Não afeta** (clicar de novo desfaz).',
        'No alerta: **Baixar** o PDF, **Abrir** a página, **Explicar em detalhe** ou ver o **Impacto no sistema** (o que já existe no nosso código e onde mexer).',
      ].join('\n'),
    );

async function configurar(i: import('discord.js').ChatInputCommandInteraction) {
  const ok = i.user.id === ADMIN_ID || i.memberPermissions?.has(PermissionFlagsBits.ManageGuild);
  if (!i.guildId || !ok) return void i.reply({ content: 'Só quem gerencia o servidor pode usar isso.', ephemeral: true });
  const canais = (await carregarCanais()) ?? {};
  const sub = i.options.getSubcommand();
  if (sub === 'ver') {
    const id = canais[i.guildId];
    return void i.reply({ content: id ? `Alertas vão para <#${id}>.` : 'Nenhum canal configurado. Use `/config canal`.', ephemeral: true });
  }
  if (sub === 'remover') {
    delete canais[i.guildId];
    await salvarCanais(canais);
    return void i.reply({ content: 'Pronto, este servidor não recebe mais alertas.', ephemeral: true });
  }
  const canal = i.options.getChannel('canal', true);
  const ch = await client.channels.fetch(canal.id);
  const perms = ch && 'permissionsFor' in ch ? ch.permissionsFor(client.user!) : null;
  const falta = [
    ['ViewChannel', 'Ver canal'], ['SendMessages', 'Enviar mensagens'], ['EmbedLinks', 'Inserir links'],
  ].filter(([f]) => !perms?.has(f as keyof typeof PermissionFlagsBits)).map(([, n]) => n);
  if (falta.length) return void i.reply({ content: `Não tenho permissão em <#${canal.id}>: faltam ${falta.join(', ')}.`, ephemeral: true });
  canais[i.guildId] = canal.id;
  await salvarCanais(canais);
  await i.reply({ content: `Pronto! Os alertas deste servidor vão para <#${canal.id}>.`, ephemeral: true });
  if (ch && 'send' in ch) await ch.send('✅ Canal configurado: os alertas da Reforma Tributária (NTs, informes, schemas e tabelas) chegam aqui.').catch(() => {});
}

client.on('interactionCreate', async (i) => {
  if (i.isAutocomplete() && i.commandName === 'aprender') {
    const q = i.options.getFocused().toLowerCase();
    const lista = TEMAS.filter((t) => t.toLowerCase().includes(q)).slice(0, 25);
    return void i.respond(lista.map((t) => ({ name: t, value: t }))).catch(() => {});
  }
  if (i.isButton() && i.customId.startsWith('acp:')) return void clicouSituacao(i).catch((e) => console.error('[acompanhamento]', e.message));
  if (i.isButton() && i.customId.startsWith('det:')) {
    await i.deferReply();
    const h = i.customId.slice(4);
    const a = (await coletar()).find((x) => hash(x.id) === h);
    if (!a) return void i.editReply('Não achei mais esse documento no portal.');
    const txt = await resumir(a, 'detalhado').catch((e) => (console.error('[ia]', (e as Error).message), null));
    return void i.editReply({ embeds: [embed({ ...a, titulo: `🔎 ${a.titulo}` }, txt ?? consumirAviso() ?? 'Não consegui explicar este documento agora.', !!txt)] });
  }
  if (i.isButton() && i.customId.startsWith('imp:')) {
    await i.deferReply();
    const h = i.customId.slice(4);
    const a = (await coletar()).find((x) => hash(x.id) === h);
    if (!a) return void i.editReply('Não achei mais esse documento no portal.');
    const txt = await analisarImpacto(a).catch((e) => (console.error('[impacto]', (e as Error).message), null));
    return void i.editReply({ embeds: [embed({ ...a, titulo: `🧩 Impacto no sistema — ${a.titulo}`.slice(0, 250), data: undefined }, txt ?? consumirAviso() ?? 'Não consegui analisar o impacto agora.', !!txt)] });
  }
  if (!i.isChatInputCommand()) return;
  if (i.commandName === 'config') return void configurar(i);
  if (i.commandName === 'sefaz') {
    await i.deferReply();
    const l = await lerSefaz();
    if (!l.length) return void i.editReply('Não consegui acessar os painéis da SEFAZ agora.');
    const fora = l.filter((x) => x.fora.length);
    const lidos = [...new Set(l.map((x) => x.chave.split(' ')[0]))].join(' e ');
    return void i.editReply({
      content: fora.length
        ? `🔴 **Com problema:**\n${fora.map((x) => `**${x.chave}** — ${x.fora.join(', ')}`).join('\n')}`.slice(0, 1900)
        : `🟢 ${lidos}: tudo verde em ${l.length} autorizadores.`,
      components: botoesSefaz(),
    });
  }
  if (i.commandName === 'aprender') {
    await i.deferReply();
    if (!aprenderAtivo()) return void i.editReply('Defina GEMINI_TOKEN no .env para usar o /aprender.');
    const tema = i.options.getString('tema', true);
    const txt = await aprender(tema).catch((e) => (console.error('[aprender]', (e as Error).message), null));
    return void i.editReply({
      embeds: [
        new EmbedBuilder()
          .setColor(0x2b7a4b)
          .setTitle(`📚 ${tema}`.slice(0, 250))
          .setDescription(txt ?? consumirAviso() ?? 'Não consegui montar a explicação agora. Tente de novo em instantes.')
          .setFooter(txt ? { text: rodapeIA() } : null),
      ],
    });
  }
  if (i.commandName === 'ajuda') return void i.reply({ embeds: [ajuda()], ephemeral: true });
  await i.deferReply();
  if (i.commandName === 'rejeicao') {
    const codigo = i.options.getString('codigo', true).trim();
    if (/^e\s*\d+/i.test(codigo)) return void i.editReply('Códigos com "E" são da NFS-e, que ainda não consigo consultar. Aqui eu respondo NF-e, NFC-e, CT-e e MDF-e.');
    const n = /\d{3,4}/.exec(codigo)?.[0];
    if (!n) return void i.editReply('Me passe só o número da rejeição, por exemplo `225`.');
    const nota = i.options.getString('nota') ?? undefined;
    const r = await explicarRejeicao(n, nota);
    if (!r) return void i.editReply([`Não achei a rejeição ${n}${nota ? ` da ${nota}` : ''} nas notas e manuais que já li.`, avisoBase()].filter(Boolean).join(' '));
    return void i.editReply({
      embeds: [
        new EmbedBuilder()
          .setColor(0xd93025)
          .setAuthor({ name: r.nota === 'NF-e' ? 'NF-e, NFC-e' : r.nota })
          .setTitle(`Rejeição ${n}`)
          .setDescription(
            [
              `> ${r.oficial.slice(0, 400)}`,
              r.explicacao?.slice(0, 2200) ?? consumirAviso() ?? 'Não consegui gerar a explicação agora; a mensagem oficial está acima e a regra completa, na fonte.',
              `**Fonte:** ${r.fontes.join(' · ')}`,
              r.outras.length ? `_Este código também existe em ${r.outras.join(' e ')}, com outro sentido: use a opção \`nota\`._` : '',
            ].filter(Boolean).join('\n\n').slice(0, 4096),
          )
          .setFooter({ text: [rodapeIA(), avisoBase()].filter(Boolean).join('  ·  ') }),
      ],
    });
  }
  if (i.commandName === 'perguntar') {
    if (!iaAtiva()) return void i.editReply('Defina GEMINI_TOKEN no .env para usar o /perguntar.');
    const p = i.options.getString('pergunta', true);
    const r = await perguntar(p, i.options.getString('nota') ?? undefined).catch((e) => (console.error('[perguntar]', (e as Error).message), null));
    if (!r) return void i.editReply(consumirAviso() ?? 'Não consegui responder agora. Tente de novo em instantes.');
    const fontes = r.fontes.join('\n');
    return void i.editReply({
      embeds: [
        new EmbedBuilder()
          .setColor(0x2b7a4b)
          .setTitle(`❓ ${p}`.slice(0, 256))
          .setDescription(`${r.texto.slice(0, 2400)}${fontes ? `\n\n**Fontes**\n${fontes}` : ''}`.slice(0, 4096))
          .setFooter({ text: [rodapeIA(), avisoBase(), 'Confira na fonte antes de aplicar.'].filter(Boolean).join('  ·  ') }),
      ],
    });
  }
  if (i.commandName === 'pendentes') {
    if (!i.guildId) return void i.editReply('Use este comando dentro de um servidor.');
    const p = await pendentes(i.guildId);
    return void i.editReply({
      embeds: [
        new EmbedBuilder()
          .setColor(p.abertas ? 0xd98a00 : 0x2b7a4b)
          .setTitle('📋 Pendentes')
          .setDescription(p.texto || '✅ Nada pendente por aqui.')
          .setFooter(p.resolvidas ? { text: `${p.resolvidas} resolvido(s) nos últimos 7 dias` } : null),
      ],
    });
  }
  if (i.commandName === 'prazos') {
    if (!iaAtiva()) return void i.editReply('Defina GEMINI_TOKEN no .env: é a IA que lê os prazos nos PDFs.');
    const nota = i.options.getString('nota') ?? undefined;
    const lista = await proximos(nota);
    const faltam = await semLeitura(ultimaColeta);
    return void i.editReply({
      embeds: [
        new EmbedBuilder()
          .setColor(0x2b7a4b)
          .setTitle(`⏰ Próximos prazos${nota ? ` — ${nota}` : ''}`)
          .setDescription(lista.length ? montarLista(lista) : 'Nenhum prazo futuro encontrado nas notas que já li.')
          .setFooter({ text: [faltam ? `Lista incompleta: ainda falta ler ${faltam} documento(s).` : '', 'Datas lidas por IA; confirme no PDF.'].filter(Boolean).join('  ·  ') }),
      ],
    });
  }
  if (i.commandName === 'verificar') {
    const n = await verificar();
    const [pendentes, quebradas] = [await naFila(), comProblema()];
    return void i.editReply(
      [
        n ? `🔔 ${n} novidade(s), enviada(s) no canal de alertas.` : pendentes ? '' : '✅ Chequei agora: nada novo desde o último aviso. Para rever a NT mais recente, use `/resumo`.',
        pendentes ? `📭 ${pendentes} aviso(s) esperando envio; tento de novo na próxima checagem.` : '',
        quebradas.length ? `⚠️ Não consegui ler: ${quebradas.join(', ')}.` : '',
      ].filter(Boolean).join('\n').slice(0, 1900),
    );
  }
  if (i.commandName === 'resumo') {
    if (!iaAtiva()) return void i.editReply('Defina GEMINI_TOKEN no .env para usar o resumo com IA.');
    const termo = i.options.getString('nt')?.trim().toLowerCase();
    const dataMs = (d?: string) => { const m = /^(\d{2})\/(\d{2})\/(\d{4})/.exec(d ?? ''); return m ? Date.UTC(+m[3]!, +m[2]! - 1, +m[1]!) : 0; };
    const pdfs = (await coletar()).filter((a) => ehPdf(a));
    // Sem termo: as NTs da reforma mais recentes (a ordem do portal desempata datas iguais).
    const candidatos = termo
      ? pdfs.filter((a) => a.titulo.toLowerCase().includes(termo)).sort((x, y) => Number(y.fonte.includes('RTC')) - Number(x.fonte.includes('RTC')))
      : pdfs.filter((a) => /RTC|Notas Técnicas/.test(a.fonte)).sort((x, y) => dataMs(y.data) - dataMs(x.data));
    if (!candidatos.length)
      return void i.editReply(termo ? `Nenhuma NT encontrada com "${termo}". O /resumo só procura notas técnicas (ex.: 2026.011); para leis e projetos use /reforma.` : 'Não encontrei nenhuma NT nos portais agora.');
    // Pega a primeira que consegue resumir (a mais recente que estiver válida).
    for (const a of candidatos.slice(0, termo ? 1 : 3)) {
      const resumo = await resumir(a).catch(() => null);
      if (resumo) return void i.editReply(mensagem(a, resumo, true, i.guildId ? await situacaoDe(i.guildId, codigo(a)) : undefined));
    }
    return void i.editReply(consumirAviso() ?? 'Não consegui resumir a NT agora. Tente de novo em instantes.');
  }
  const mov = (await coletar()).filter((a) => a.fonte.startsWith('Câmara – tramitação'));
  await i.editReply({ embeds: mov.slice(0, 10).map((a) => embed(a)) });
});

await client.login(DISCORD_TOKEN);
