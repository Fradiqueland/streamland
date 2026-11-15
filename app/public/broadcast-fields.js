// Shared with the local API so each destination accepts exactly what its editor displays.
const yesNo = [['true','Sim'],['false','Não']];
const select = (label, choices) => ({label, type:'select', choices});
const flag = label => select(label, yesNo);
export const broadcastFields = {
 title:{label:'Título',max:100}, description:{label:'Descrição',type:'textarea',max:5000},
 tags:{label:'Etiquetas (separadas por vírgulas)',type:'tags'},
 thumbnail:{label:'Miniatura',type:'image'}, eventId:{label:'Emissão do YouTube (URL ou ID)',max:250},
 broadcaster:{label:'Canal Twitch (nome ou URL)',max:120}, category:{label:'Categoria',type:'category'},
 visibility:select('Visibilidade',[['public','Público'],['unlisted','Não listado'],['private','Privado']]),
 playlists:{label:'Playlists do YouTube',type:'playlists'},
 audience:flag('Criado para crianças'), synthetic:flag('Conteúdo alterado ou gerado por IA'),
 language:{label:'Idioma do título e da descrição',type:'language'},
 recordingDate:{label:'Data da gravação',type:'date'},
 license:select('Licença',[['youtube','Licença padrão do YouTube'],['creativeCommon','Creative Commons']]),
 embed:flag('Permitir incorporação'),
 liveReact:select('Reagir em direto',[['eligible','Permitir canais elegíveis'],['off','Desativar']]),
 age:flag('Restrição de idade (18+)'), paid:flag('Promoção paga'),
 autoChapters:flag('Capítulos automáticos'), autoPlaces:flag('Locais automáticos'), autoConcepts:flag('Conceitos automáticos'),
 audioLanguage:{label:'Idioma da transmissão',type:'language'},
 captions:{label:'Certificação das legendas',max:250}, location:{label:'Localização da gravação',max:250},
 comments:select('Comentários',[['on','Ativar'],['pause','Pausar'],['off','Desativar']]),
 moderation:select('Moderação de comentários',[['none','Nenhuma'],['basic','Básica'],['strict','Rigorosa'],['all','Reter todos']]),
 commenters:select('Quem pode comentar',[['everyone','Qualquer pessoa'],['subscribers','Subscritores e membros']]),
 commentOrder:select('Ordenar comentários',[['top','Classificação mais alta'],['newest','Mais recentes']]),
 showLikes:flag('Mostrar o número de gostos'),
 chatEnabled:flag('Chat em direto'), chatReplay:flag('Repetição do chat em direto'),
 chatSummary:flag('Resumo do chat em direto'), chatTranslate:flag('Tradução do chat em direto'),
 leaderboard:flag('Tabela de classificação'),
 participants:select('Quem pode enviar mensagens',[['everyone','Qualquer pessoa'],['subscribers','Subscritores'],['approved','Utilizadores aprovados']]),
 reactions:flag('Reações em direto'), slow:flag('Modo lento'),
 slowSeconds:{label:'Intervalo entre mensagens (segundos)',type:'number',min:1,max:300},
 gameId:{label:'Categoria Twitch (nome para pesquisa ou ID)',type:'game'},
 twitchLanguage:{label:'Idioma da transmissão',type:'language'}, followers:flag('Chat apenas para seguidores'),
 subscribers:flag('Chat apenas para subscritores'), emotes:flag('Apenas emotes'),
 audienceNote:{label:'Público da transmissão',max:200}, eventNotes:{label:'Notas para o painel da plataforma',type:'textarea',max:2000}
};

const manualYouTube = ['liveReact','age','paid','autoChapters','autoPlaces','autoConcepts','audioLanguage','captions','location','comments','moderation','commenters','commentOrder','showLikes','chatEnabled','chatReplay','chatSummary','chatTranslate','leaderboard','participants','reactions','slow','slowSeconds'];
const manualProfiles = {
 Facebook:['title','description','thumbnail','audienceNote','eventNotes'],
 Instagram:['title','audienceNote','eventNotes'],
 TikTok:['title','thumbnail','audienceNote','eventNotes'],
 LinkedIn:['title','description','thumbnail','eventNotes'],
 Restream:['title','description','eventNotes'],
 'Amazon Live':['title','thumbnail','eventNotes'],
 Personalizado:['title','description','tags','thumbnail','eventNotes']
};
export function broadcastProfile(platform) {
 if (platform === 'YouTube') return {target:'eventId', direct:['title','description','tags','thumbnail','visibility','category','playlists','audience','synthetic','language','recordingDate','license','embed'], manual:manualYouTube};
 if (platform === 'Twitch') return {target:'broadcaster', direct:['title','gameId','tags','twitchLanguage','slow','slowSeconds','followers','subscribers','emotes'],manual:[]};
 return {direct:[],manual:manualProfiles[platform] || manualProfiles.Personalizado};
}
export function fieldLimit(key, platform) {
 if (key === 'title' && platform === 'Twitch') return 140;
 if (key === 'title' && platform === 'Facebook') return 254;
 return broadcastFields[key].max;
}

export function sharedProfile(platform){
 const p=broadcastProfile(platform);
 if(platform==='Facebook')return {direct:['title','description','thumbnail'],manual:['audienceNote','eventNotes']};
 // Event IDs, account names and YouTube playlist IDs belong to one destination.
 return {direct:p.direct.filter(k=>k!=='playlists'),manual:p.manual};
}
