# Deixa — direção de interface

## Direção

- Janela de transcrição para leitura e cópia durante uma reunião; sucesso é localizar e copiar a fala sem interromper a conversa.
- Estado de captura e piloto automático devem ser visíveis, compreensíveis e interrompíveis.
- BOLD 1/5 · ORDEM 4/5 · DENSIDADE 3/5 · MOTION 0/5.
- Referências: convenções nativas do macOS para janela e menus; interface atual da Deixa para cores e identidade. Anti-referência: painel de métricas que compete com a conversa.
- Piso: texto legível, teclado, estados de erro, privacidade e rolagem nativa. Não prometer latência ou cobertura não medidas.

## Tokens

Todo valor de cor, tamanho e movimento no CSS vem desta tabela (`:root` em `web/styles.css`); nenhuma cor fixa fora dela. Um token novo entra aqui antes de entrar no CSS.

| Papel | Token CSS | Escuro | Claro |
| --- | --- | --- | --- |
| Fundo | `--bg` | `#0e1116` | `#f4f6f9` |
| Painel | `--panel` | `#161b22` | `#ffffff` |
| Painel suave | `--panel-soft` | `#1c2230` | `#edf1f7` |
| Borda (divisores de painel e cartão) | `--border` | `#262d3a` | `#c6cfdb` |
| Borda de controle (só campos, botões e chips; contraste de 3:1 ou mais com o painel e com o fundo) | `--border-strong` | `#6b7788` | `#738196` |
| Texto | `--text` | `#e6edf3` | `#17202d` |
| Secundário | `--muted` | `#8b97a8` | `#435166` |
| Ação/foco | `--accent` | `#4c9aff` | `#0758b8` |
| Texto sobre ação | `--on-accent` | `#07101f` | `#ffffff` |
| Participante | `--remote` | `#ffb454` | `#8b4200` |
| Minha voz/sucesso | `--me` | `#5ad1a5` | `#006b50` |
| Erro/captura | `--danger` | `#ff6b6b` | `#b3232f` |
| Texto sobre erro | `--on-danger` | `#1a0505` | `#ffffff` |
| Aviso (degradado, sem fonte; não é erro) | `--warning` | `#ffb454` | `#8b4200` |

Tipografia: fonte do sistema; escala 12, 14, 16, 20, 24 px, com piso de 12 px (nada menor, nem rótulo em caixa alta). Corpo 14 px; transcrição e resposta 16 px; título da página (h1) 20 px; primeira linha da resposta 20 px/600; título de cartão 14 px/600; rótulos, metadados e controles pequenos 12 px. Espaçamento: 4, 8, 12, 16, 24, 32 px. Raios: 4, 8, 10, 999 px. Elevação: superfície sem sombra; janela conforme macOS.

Movimento: `--motion-fast` 150 ms para qualquer fade ou transição (nada acima disso). Com redução de movimento ligada não há animação nenhuma (`animation: none`), nem o pulso da captura: o estado vira cor e texto. Alvo mínimo dos controles pequenos: `--target-sm` 32 px no desktop e 44 px até 900 px.

Componentes: controles e painéis em `web/index.html` e `web/styles.css`; sem novo framework. Variantes:

- Botão: borda `--border-strong`, fundo `--panel-soft`, 14 px; primário em `--accent` com `--on-accent` (vira `--danger` com `--on-danger` enquanto captura); desabilitado com opacidade e cursor de bloqueio; hover só muda a borda, pressionado escurece o fundo.
- Controle pequeno (uma única variante para `a.ghost`, `button.ghost`, copiar do cartão, chip, botões dos cabeçalhos de painel, faixas e avisos): 12 px, altura mínima `--target-sm`, mesmo hover e foco. Marcações opcionais usam `aria-disabled` com a razão em `title`.
- Foco: anel de 3 px em `--accent` com 2 px de respiro, em todo controle e em toda área rolável (`tabindex=0`, com `aria-label`).
- Rascunho de fala (`.line.draft`): texto `--muted` em itálico, rótulo na cor cheia do falante; nunca opacidade.
- Selo "sem fonte na sua base": `--warning`, não `--danger`.

## Rolagem

Transcrição é um log com rolagem nativa independente. Seguir as novas falas somente enquanto o usuário estiver próximo do fim; uma rolagem manual pausa o acompanhamento. Captura, piloto e cópia ficam alcançáveis em janela baixa; em telas estreitas, painéis secundários vão abaixo do texto.

Resposta: nunca rola sozinha para o fim. A primeira linha (o que falar) fica no topo; a resposta nova começa com a rolagem em 0 e mostra "verificando na base… N s" enquanto espera (sem streaming falso). A resposta anterior fica recolhida no fim da área ("Resposta anterior", um nível). Em janela média (até 1200 px) a linha da resposta ganha mais altura que o radar (7fr/4fr) e os cabeçalhos dos painéis ficam numa linha só; até 900 px o cabeçalho da página é fixo (Parar sempre ao alcance, cerca de 120 px em 375 px), `.answer` e `.radar-body` rolam dentro de um teto de 40dvh e os campos de baixo continuam alcançáveis. Alturas usam `dvh` com `vh` de reserva.

### Matriz de rolagem

| Região | Comportamento |
| --- | --- |
| Transcrição (`log`) | Acompanha o fim só enquanto o usuário está a menos de 48 px do fim. Rolar para cima pausa e mostra [Ir para recentes (N)], com as falas novas desde a pausa; voltar ao fim, marcar "acompanhar" ou usar o botão retoma. Uma única função decide o estado (caixa, botão e contador). |
| Resposta | Nunca rola sozinha. A primeira linha fica no topo; a resposta nova começa em 0. |
| Contexto agora (topo do corpo do Radar) | Itens novos entram no topo, no máximo 6 guardados e 3 visíveis + "ver mais (N)". Mesma regra de compensação do Radar: com a leitura rolada, a posição é compensada pela altura que entrou e aparece "novo cartão ↑". Cada item é um `article` (`.ctx-item`) com título em botão (`aria-expanded`, expande o trecho de 2 linhas), fonte curta + selo "confidencial" (`--warning`), "porque ouvi: termos" em `--muted` 12 px e a ação pequena "Perguntar" (só preenche o campo de pergunta; nunca envia). Estados: desligado, base vazia, aguardando e com itens; funciona com o Radar desligado. |
| Radar (lista) | Cartões novos entram no topo. Se o usuário já rolou, a posição é compensada pela altura que entrou (a leitura não pula) e aparece o aviso "novo cartão ↑" que leva ao topo. O resumo do que a reunião já produziu fica no topo da lista e leva à seção. Regerar um cartão preserva se ele estava recolhido. |
| Até 900 px | Uma coluna; cabeçalho fixo; `.answer` e `.radar-body` rolam dentro de 40dvh; transcrição até 60dvh; controles pequenos de 44 px. |
| Janela baixa | Cabeçalho, captura, pergunta e Fechar nunca saem da tela; só o miolo rola. |

Toda região que rola recebe foco por teclado (`tabindex=0`) com nome acessível.

## Segurança e estados

O app abre sem capturar. Piloto automático é uma escolha explícita da sessão, sempre reversível, com aviso de que o uso do microfone é apenas indício de call. Mostrar inicialização, aguardando fala, captura, detector indisponível e erro de permissão. Transcrição e áudio não são gravados por padrão. Sem respostas e análises automáticas remotas.

Reunião encerrada: ao parar, a transcrição fica só na janela e um aviso no painel oferece Copiar ata, Baixar ata, Salvar na base e Nova reunião (o texto curto do banner diz que a base guarda decisões e compromissos, nunca a transcrição). "Salvar na base" tem quatro estados no mesmo botão, de largura fixa e com `aria-disabled` para não perder o foco: normal, "Extraindo decisões…" (Radar vazio e modelo local) ou "Salvando…", "Salvo na base ✓" com toast do arquivo, e erro em toast com o botão de volta; salvar conta como reunião preservada para a guarda de fechar; iniciar por cima de uma reunião existente pede confirmação. Fechar a janela ou sair (⌘Q) com reunião ativa ou não exportada pede confirmação no app nativo. Downloads usam o painel "Salvar como" do macOS.

## Interruptores da reunião

"Responder sozinho", "Radar" e "Contexto" ficam no cabeçalho como interruptores compactos (`role=switch`). Valem só para a reunião em andamento e ficam na memória. "Responder sozinho" e "Radar" começam desligados; "Contexto" começa ligado (é busca local na base, sem IA: "Busca na sua base enquanto a conversa acontece. Local, sem IA."). Todos voltam ao padrão quando a captura para. Ligar não dispensa a política de rede: IA remota continua exigindo autorização da sessão. Os textos vazios dizem o estado real ("Resposta automática desligada — pergunte abaixo ou aperte ⌘↵…"; "Radar desligado…"). ⌘↵ responde à última fala a partir do formulário de perguntas (ou fora de qualquer campo), ignora tecla segurada e não invade o campo "Assunto". "Preparar assunto" mostra "Preparando…", desabilita botão e chips durante o pedido e só limpa o campo quando o cartão sai; falha aparece junto ao formulário.

## Agente (Mandar para agente)

- **Botão "Agente"** no cabeçalho, ao lado dos interruptores: ícone + texto (em até 600 px só o texto), `aria-haspopup="dialog"`, atalho ⌘⇧A. O banner de reunião encerrada tem também "Mandar para agente". Os dois são botões comuns (nunca o primário azul, que é da captura).
- **Diálogo**: `<dialog>` nativo e modal (foco preso, Esc fecha, o foco volta ao botão de origem; clicar fora não fecha, para não perder o texto). Largura até 640 px; até 600 px ocupa a tela inteira (`100dvh`). Cabeçalho (título + Fechar) e rodapé (Cancelar + "Abrir no Terminal") ficam sempre visíveis; só o miolo rola, com `tabindex=0` e nome acessível.
- **Ordem**: Agente (segmento de rádios; indisponível desabilitado com `title` "não encontrado no seu shell"; lembra o último em `localStorage`) → "O que você quer que ele faça" (textarea obrigatória, contador 0/4000) → "Levar junto" (caixas; vazio fica desabilitado com "(vazio)"; Radar, Respostas e Contexto marcados quando há conteúdo, Falas desmarcado, com minutos de 1 a 60) → "Pasta" → "Ver o que vai".
- **Prévia**: resumo (agente, pasta, tamanho, linhas removidas, cortes) e dois `<pre>` roláveis (pedido e `CONTEXTO.md`). Qualquer mudança nos campos esconde a prévia e o aceite. Com conteúdo da reunião aparece a faixa de aviso (`--warning`) "Isto vai para o <Agente>, que usa modelo na nuvem. Inclui conteúdo da reunião." com a caixa obrigatória "Entendo e quero enviar".
- **Primário "Abrir no Terminal"**: desabilitado até haver prévia válida e, se preciso, o aceite; "Abrindo…" durante o envio (Esc e Cancelar ficam bloqueados). Sucesso fecha o diálogo e mostra toast "<Agente> aberto no Terminal · <pasta>" com **Abrir pasta**. Erros ficam no diálogo (`role=alert`, `--danger`); prévia expirada refaz a prévia sozinha.
- Só tokens existentes; sem animação acima de `--motion-fast`; claro e escuro; alvos `--target-sm` (32 px no desktop, 44 px até 900 px) nos controles do diálogo, inclusive o campo de minutos; Esc, Cancelar e Fechar ficam bloqueados enquanto o pedido abre ("Abrindo…"); Enter no campo de minutos não fecha o diálogo.

## Mensagens e estados de falha

- Mensagens passageiras (copiado, salvo, falha de rede) aparecem em uma região no rodapé: `role=status` para informação, `role=alert` para erro, somem sozinhas em 7 s e têm botão de dispensar. A mesma mensagem não empilha.
- Avisos persistentes ficam em faixa abaixo do cabeçalho até a causa sumir ou o usuário dispensar: permissão de captura negada (com [Abrir Ajustes] e "Depois de liberar, reabra a Deixa."), transcrição parada (com [Reiniciar transcrição]) e conexão com a Deixa local (Reconectando… / Recarregue a janela).
- Resposta degradada (modelo local fora do ar) usa o token de aviso, não o de erro: mostra o trecho literal da base com [Tentar de novo]. "Sem base" continua só para recuperação vazia. Tempo esgotado (30 s) e cancelamento têm textos próprios.
- Rodapé da base: `N trechos na base · Vault atualizado há X min` (minutos em PT-BR, singular/plural), `Vault indisponível — última cópia` quando a fonte some, e nada quando a sincronização está desligada. O cartão "Sua base está vazia" diz "Sincronizando o Vault…" enquanto a primeira sincronização roda.
- Preparando: o botão principal vira "Preparando…" e aparece [Cancelar]. Base vazia mostra um cartão com a pasta, [Abrir pasta] (app nativo) e [Recarregar base]. Erros do radar aparecem no próprio painel do radar.
- Texto sem jargão (nada de ASR, effort, tok, cache) e nunca com caminho de arquivo ou comando de instalação.
- Recursos 0.3.0 (motor dual, busca `⌘K`, anexos ancorados, seleção de falas, Radar editável/calibrável, Conduzir e palco de diagramas SVG) reutilizam estritamente os mesmos tokens de cor, escala tipográfica (`12, 14, 16, 20, 24 px`), borda de controle (`--border-strong`) e alvos (`--target-sm`) nos temas escuro e claro. O palco visual (`#visual-dialog` / janela limpa) isola o tema do diagrama sem alterar a miniatura do painel.
