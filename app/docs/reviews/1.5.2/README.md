# Revisão do Streamland 1.5.2

Revisão efetuada em 14 de novembro de 2026 sobre o código recuperado dos instaladores distribuídos da versão 1.5.1. O ramo remoto principal ainda continha a versão 1.3.2; a recuperação preserva as funções e decisões já entregues na 1.5.1.

## Correções

- Os campos excluídos da aplicação em lote deixam de bloquear a validação do formulário. Um valor inválido numa opção não selecionada, como o intervalo do chat, impedia guardar as restantes definições.
- O gestor de atualizações aceita instaladores Mac PKG em feeds assinados, conserva a extensão e rejeita formatos pertencentes a outro sistema operativo.
- A preparação do yt-dlp termina com erro controlado quando uma escrita devolve zero bytes, evitando um ciclo sem progresso.
- A preparação dos runtimes utiliza as versões efetivamente distribuídas. Os arquivos e os ficheiros extraídos têm tamanho e SHA-256 fixados; uma extração inválida preserva os ficheiros existentes.
- Electron atualizado de 45.3.2 para 45.3.3. Playwright de verificação atualizado de 1.56.1 para 1.65.1. Node 24.22.3, FFmpeg/FFprobe 9.0.2 e yt-dlp 2026.10.26 foram verificados e mantidos.
- A compilação Mac inclui agora a produção reproduzível do instalador universal PKG, com os mesmos identificadores de instalação e dados. As dependências necessárias aos utilizadores continuam incluídas nos pacotes.

As alterações preservam os ficheiros multimédia originais, a aplicação das definições a vários destinos, a troca de ecrã durante a emissão e a distinção entre gravação independente sem marca de água e emissão/gravação do estúdio em direto com marca de água.

## Verificações concluídas

| Verificação | Resultado |
| --- | --- |
| Regressão completa, 10 ciclos sobre o mesmo código da aplicação | 944 aprovados, 0 falhas e 7 testes Windows ignorados em cada ciclo |
| Total dos 10 ciclos | 9 440 aprovações; 70 ocorrências de testes ignorados |
| Transporte real local HTTP/RTMP e FFmpeg 9.0.2 | 6 aprovados, 0 falhas |
| Emissões simultâneas para saída local sem rede | 7 emissões durante 30 segundos, sem interrupções |
| Aplicação em lote, com respostas HTTP de fornecedores controladas | 25 canais YouTube e 20 páginas Facebook; 90 escritas simuladas; uma leitura da miniatura original |
| Campos opcionais e eventos do formulário | Regressão exercitada com DOM e respetiva validação de formulário em dez idiomas |
| Auditoria npm | 0 vulnerabilidades comunicadas |
| Instalador Windows extraído | 165 ficheiros comparados por tamanho e SHA-256; código empacotado idêntico ao revisto |
| Instalador Mac extraído | 94 ficheiros comparados por SHA-256; permissões de execução conservadas |
| Código do executável Electron | Secções de código e dados constantes iguais ao arquivo oficial 45.3.3; recursos Streamland e versão 1.5.2 |

Os resultados completos, o resumo de cada ciclo e os hashes dos instaladores estão em [verification.json](verification.json). O resumo de vulnerabilidades refere-se à auditoria npm, não a uma certificação de segurança integral.

## Limites da verificação

Os pacotes foram construídos e inspecionados neste ambiente Linux. A instalação e execução nativas dos novos instaladores em Windows e macOS, os sete testes exclusivos do Windows, contas reais das plataformas e dispositivos reais continuam por verificar. Os ensaios de captura utilizaram fontes e eventos controlados.

A verificação visual Playwright não foi concluída: o Chromium foi bloqueado pela restrição de sockets Unix do ambiente. Os testes DOM e de eventos passaram, mas não substituem a inspeção visual dos ecrãs. Os instaladores não têm assinatura de código; o pacote Mac não foi notarizado.

O resultado significa ausência de falhas detetadas nos ensaios concluídos, sem garantir ausência absoluta de bugs ou equivalência a testes em todos os sistemas e contas.

## Código e reprodução

As alterações foram preparadas no ramo `review/streamland-1.5.2-audit`. A publicação deste ramo no GitHub foi autorizada explicitamente pelo utilizador em 15 de novembro de 2026. Nenhum pedido de integração nem lançamento público foi criado.

Num ambiente de desenvolvimento com Node 24.22.3 e FFmpeg/FFprobe 9.0.2 disponíveis:

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run check
npm run test:review
node --test --test-concurrency=1 test/optional/wire.test.mjs test/optional/live-wire.test.mjs
node scripts/soak-check.mjs --seconds 30 --streams 7
```
