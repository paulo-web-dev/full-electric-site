# Integração — agente do WhatsApp (n8n) ↔ CRM

Campanha click-to-WhatsApp no Meta abre a conversa direto no WhatsApp: não
passa por página do site, não carrega UTM e o formulário nunca é preenchido.
Sem isto, o lead fica só no WhatsApp. O agente de IA que atende a conversa
(no n8n) lê e grava leads no CRM pelas rotas abaixo, e toca a fila de
follow-up automático.

Regras do projeto que valem aqui: CLAUDE.md §3.7 (LGPD) e §6.4 (CRM).

## Autenticação

Todas as rotas `/api/agent/*` exigem:

```
Authorization: Bearer <API_TOKEN>
```

Token fixo, não sessão. Respostas de erro têm sempre `error` (código estável)
e `mensagem` (texto em português dirigido ao agente — é um modelo de
linguagem decidindo o que fazer em seguida; leia a mensagem).

| Status | `error` | Quando |
|---|---|---|
| `401` | `unauthorized` | token ausente ou errado |
| `500` | `server_misconfigured` | `API_TOKEN` ausente no servidor ou com menos de 32 caracteres (fica logado) — avise a equipe, não repita |
| `429` | `rate_limited` | escrita acima do teto por hora com o token, padrão 600 (`Retry-After` em segundos até abrir uma vaga) — espere e repita |
| `503` | `banco_indisponivel` | banco fora do ar — repita com intervalo |

## `GET /api/agent/leads?telefone=...`

Chamado a cada mensagem recebida: "quem é esta pessoa?". O telefone aceita
`+55`, máscara ou só dígitos — contam os 10–11 dígitos nacionais.

Não achou → **200**, não 404 (contato novo é fluxo normal):

```json
{ "encontrado": false, "telefone": "(41) 98888-1253", "telefoneE164": "5541988881253" }
```

Achou:

```json
{
  "encontrado": true,
  "lead": {
    "id": "cmf1x9k2c0000abcd1234efgh",
    "nome": "Maria Souza",
    "telefone": "(41) 98888-1253",
    "telefoneE164": "5541988881253",
    "status": "CONTATADO",
    "modeloInteresse": "S60",
    "uso": "Ir ao trabalho",
    "origem": "meta-whatsapp",
    "optOut": false,
    "followupsEnviados": 1,
    "ultimoFollowup": "2026-08-27T13:00:00.000Z",
    "proximoContatoEm": null,
    "criadoEm": "2026-08-26T18:12:40.000Z",
    "atualizadoEm": "2026-08-27T13:00:00.000Z",
    "notas": [{ "texto": "[follow-up 1] Oi Maria, ...", "criadoEm": "2026-08-27T13:00:00.000Z" }]
  }
}
```

`notas` traz as 10 mais recentes. **`optOut: true` significa que a pessoa
revogou o contato: não insista em agendar nem em vender — responda o que ela
perguntar e encerre.** `telefone` é como o CRM grava (máscara); `telefoneE164`
é como o WhatsApp espera.

## `POST /api/agent/leads` — upsert por telefone

```json
{
  "telefone": "+55 41 98888-1253",
  "nome": "Maria Souza",
  "modeloInteresse": "S60",
  "uso": "Ir ao trabalho",
  "origem": "meta-whatsapp",
  "status": "CONTATADO",
  "proximoContatoEm": "2026-08-30T14:00:00-03:00",
  "observacao": "Gasta R$ 300/mês de ônibus, quer test drive no sábado.",
  "optOut": true
}
```

| Campo | Obrigatório | Regra |
|---|---|---|
| `telefone` | sim | chave do upsert; 10–11 dígitos nacionais, com ou sem +55; inválido → `400 telefone_invalido` |
| `nome` | não | até 120. Lead criado sem nome fica como "Sem nome" até o agente descobrir |
| `pushName` | não | até 120; nome de perfil do WhatsApp (a uazapi manda junto). Usado como nome inicial **só na criação e só se `nome` não veio**; nunca sobrescreve nome existente |
| `modeloInteresse` | não | até 120; nome comercial como no site (S60, E30…) ou "Ainda não sei" |
| `uso` | não | até 60; o CRM usa `Ir ao trabalho`, `Delivery`, `Uso pessoal` |
| `origem` | não | até 40, livre (`meta-whatsapp`, `meta-c1`…), padrão `whatsapp-automacao`. **Só na criação**: lead existente mantém a origem original |
| `status` | não | `NOVO`, `CONTATADO`, `NEGOCIANDO`, `TEST_DRIVE_AGENDADO` (este exige `proximoContatoEm`). Outro valor → `400 status_invalido` |
| `proximoContatoEm` | só com test drive | ISO 8601 com fuso, ex. `2026-08-30T14:00:00-03:00` |
| `observacao` | não | até 2000; vira nota `[agente] …` |
| `optOut` | não | **só `true`**: a pessoa pediu para não ser mais contatada. `false` → `400 optout_invalido`; revogação não se desfaz pela API |

**Só os campos enviados mudam.** Um POST com só `nome` não apaga o
`modeloInteresse` já salvo. Mudança de status gera nota
`[agente] Status: X → Y`; outras mudanças não geram nota.

**`VENDIDO` e `PERDIDO` → `403 status_reservado_ao_humano`**, de propósito:
venda tem valor e data, perda tem motivo, e ambas são registradas por uma
pessoa no painel. Uma alucinação do modelo não pode sujar o faturamento nem
o relatório de perdas. A `mensagem` do 403 diz o que fazer no lugar (escrever
em `observacao`; ou `optOut: true` se foi revogação).

Resposta: `201 { ok, leadId, status, criado: true }` ao criar; `200 { …,
criado: false }` ao atualizar. Guardar o `leadId` é conveniência — o próximo
POST com o mesmo telefone cai no mesmo lead.

Lead novo nasce com registro de consentimento `whatsapp_automacao` (data,
hora e versão da política). Ver "LGPD" abaixo: o agente só pode criar o lead
depois da concordância.

## `GET /api/agent/followups` — fila de retomada

Devolve quem está elegível a receber uma mensagem automática de retomada.
Qual mensagem mandar (etapa 1d / 3d / 10d) é decisão do n8n; aqui só a parte
que depende do banco:

- `optOut = false`;
- menos de **3** follow-ups enviados;
- status fora de `VENDIDO` e `PERDIDO`;
- nenhum follow-up nas últimas **24 h**.

Ordenado por `atualizadoEm` crescente (quem está parado há mais tempo
primeiro), no máximo 200.

```json
{
  "total": 2,
  "fila": [
    {
      "leadId": "cmf1x9k2c0000abcd1234efgh",
      "nome": "Maria",
      "telefone": "(41) 98888-1253",
      "telefoneE164": "5541988881253",
      "status": "CONTATADO",
      "modeloInteresse": "S60",
      "diasSemContato": 3,
      "followupsEnviados": 1
    }
  ]
}
```

`nome` é só o primeiro nome, ou `"tudo bem"` quando não se sabe (para
`Oi {{nome}}`). `diasSemContato` conta a partir de `ultimoFollowup` se
houver, senão de `atualizadoEm` — o próprio follow-up não zera a contagem
como se fosse resposta da pessoa.

## `POST /api/agent/followups` — marcar como enviado

Depois de mandar a mensagem:

```json
{ "leadId": "cmf1x9k2c0000abcd1234efgh", "etapa": 1, "mensagem": "Oi Maria, tudo bem? ..." }
```

Incrementa o contador, grava a hora e cria a nota `[follow-up 1] …`.
Resposta `{ ok: true, followupsEnviados: 2 }`; `404 lead_nao_encontrado` se o
`leadId` não existe. Se o lead já estava com `optOut`, a resposta vem com
`aviso` — a mensagem fica registrada, mas o agente deve parar.

## `GET /api/agent/conversas?telefone=...` — estado da conversa

A memória do n8n não persiste entre execuções; sem isto o agente se
apresenta de novo a cada mensagem. Chame no início de **toda** mensagem
recebida (sem rate limit). Sempre `200`, nunca `404` — conversa inexistente
devolve o estado vazio:

```json
{ "historico": [], "pausado": false, "pausadoAte": null }
```

Com conversa gravada:

```json
{
  "historico": [
    { "role": "user", "content": "Quanto custa a S60?" },
    { "role": "assistant", "content": "O valor eu consulto com a equipe..." }
  ],
  "pausado": true,
  "pausadoAte": "2026-08-31T10:30:00.000Z"
}
```

**`pausado` já vem calculado pelo servidor** (`pausadoAte` no futuro) — o
n8n não compara datas. **Se `pausado: true`, o agente não responde**: um
humano assumiu a conversa pelo celular.

## `POST /api/agent/conversas` — gravar histórico, pausar, despausar

Upsert por telefone (mesma máscara do CRM). Campos opcionais — envie ao
menos um:

| Campo | Regra |
|---|---|
| `historico` | array de `{role, content}`, `role` em `user`/`assistant`, `content` string. **Substitui o histórico inteiro** (mande a versão já podada). Máximo 100 KB serializado (→ `400 historico_grande`); o servidor ainda corta nos **16 itens mais recentes** |
| `pausarMinutos` | número de 1 a 1440 (24 h). Seta `pausadoAte = agora + N min`. Use quando um humano assumir |
| `despausar` | só `true`. Zera a pausa (`pausadoAte = null`) |

`pausarMinutos` e `despausar` juntos → `400 pausa_conflitante`. Resposta:
`{ ok: true, pausado, pausadoAte }`.

Retenção: conversa sem mensagem há **90 dias** é apagada pelo expurgo
semanal (`/api/admin/expurgo`) — prazo declarado na política de privacidade
(seção 2). O histórico serve só de contexto: dado de cadastro continua indo
para `/api/agent/leads`, com o passo de consentimento.

## Enriquecimento offline (`scripts/enriquecer-leads.mjs`)

Fora das rotas: um script sob demanda (sem cron) lê o histórico de
`ConversaAgente` e preenche, via API da Anthropic (`claude-sonnet-4-6`),
o nome (só se o atual é vazio ou "Sem nome"), o `resumoAgente` (exibido na
ficha como "Resumo da conversa (gerado por IA)") e o `uso` (só se vazio).
Dry-run por padrão; `--confirmar` grava; `--limite=N` e `--telefone=X` para
depurar. Na VPS: `docker compose exec app node scripts/enriquecer-leads.mjs`.
Requer `ANTHROPIC_API_KEY` no `.env`. Conversa sem lead é pulada — o script
nunca cria lead (sem consentimento não há cadastro).

O prompt, o modelo e a chamada à API ficam em `lib/resumoConversa.mjs`; a
tela `/admin/exportar-resumo` usa a mesma função (abaixo).

## Exportar resumo e etiquetas em lote (triagem fora do sistema)

Fluxo: `/admin/exportar-resumo` gera um CSV (ou JSON) com uma linha por
lead — `telefone,nome,status,etiquetas,resumo,uso,ultima_mensagem_em,
quem_falou_por_ultimo,dias_sem_resposta,total_mensagens,followups_enviados,
opt_out` — que a equipe cola numa conversa com o Claude; o CSV que volta
(`telefone,etiqueta`, colunas extras ignoradas) é colado em
`/admin/etiquetas`, com pré-visualização antes de gravar.

Fontes das colunas de conversa, em ordem: `ConversaAgente` (histórico podado
em 16 itens, sem data por mensagem → `total_mensagens` é "até 16" e
`ultima_mensagem_em` é o `atualizadoEm` da conversa) e, **só** para lead sem
`ConversaAgente` (atendido à mão), a uazapi:

| Chamada | Uso |
|---|---|
| `POST {UAZAPI_BASE_URL}/chat/find` · header `token` · body `{operator:"AND", sort:"-wa_lastMsgTimestamp", limit:200, offset, wa_isGroup:false}` | lista de chats (`chats[]` com `wa_chatid`, `phone`, `wa_lastMsgTimestamp`, `wa_lastMessageSender`; `pagination.hasNextPage`) |
| `POST {UAZAPI_BASE_URL}/message/find` · body `{chatid, limit:100, offset:0}` | mensagens do chat, da mais nova para a mais antiga (`messages[]` com `fromMe`, `messageTimestamp`, `text`; `hasMore`) |

Resumo novo para esses leads só com a caixa de confirmação marcada na tela
(custo estimado antes), com a mesma função do script, gravado em
`resumoAgente`. Cada download grava um `ExportacaoLog` (data, formato,
registros, filtros, resumos gerados, IP e navegador) — o rastro aparece no
pé da própria tela.

Casamento por telefone (`lib/casamentoTelefone.ts`): sempre pela **forma
canônica** dos dois lados (`telefoneCanonico`, `lib/telefone.mjs`). O JID do
WhatsApp omite o nono dígito dos celulares de DDD >= 31 (mantém para 11–30):
número nacional com 10 dígitos, DDD >= 31 e assinante começando em 6–9 é
celular e o canônico ganha o 9 depois do DDD; assinante 2–5 é fixo e fica.
Nada é regravado — só a comparação usa a canônica; a coluna `telefone` do
CSV exportado já sai canônica. Em `/admin/etiquetas`, linha que casou pelo
nono dígito aparece como estado a **confirmar** (caixa por linha): fixo
antigo com assinante 6–9 viraria celular inexistente, e o dono prefere ver.
Mais de um lead com a mesma canônica é duplicado (site com 11 × WhatsApp
com 10): não casa, fica marcado.

No histórico enviado para resumo entram só mensagens `Conversation` e
`ExtendedTextMessage` com texto — `ReactionMessage` ("👍") e mídia sem
legenda são descartadas (validado em `testar-uazapi.mjs`, 08/09/2026).

Diagnóstico dos telefones (só leitura):
`docker compose exec app node scripts/checar-telefones.mjs`.
Confirmação dos campos da uazapi na instância real (só leitura, 3 chats e
3 mensagens): `docker compose exec app node scripts/testar-uazapi.mjs`.

## Rate limit: 600 gravações por hora, por token

Vale para todos os `POST` de `/api/agent/*` (leads, followups e conversas),
num balde só, que é só do agente: as telas do admin não passam por rate
limit (são protegidas por sessão). `GET` não tem limite (é consultado a cada
mensagem e só lê). O limite é **por token**, não por IP: o agente sai de um
IP só, então um limite por IP seria o teto da campanha inteira. Código:
`limiteDeEscritaDoAgente` em `lib/agente.ts`; números em `lib/rateLimit.ts`.

- **Volume real**: cada mensagem de cliente custa 2–3 gravações (conversa,
  lead, nota). O teto antigo, 60/h, foi atingido em produção em 08/12/2026
  com pouco movimento, e a gravação recusada do histórico fez a resposta
  pronta não chegar ao cliente. 600/h cobre 200–300 mensagens/h. O teto
  existe para segurar laço descontrolado, não o atendimento.
- **Dano contido**: se o token vazar, o pior caso é ~14.400 gravações por
  dia, todas com a mesma `origem`, apagáveis pelo filtro de `/admin/leads`.
  Não é defesa contra vazamento (isso é trocar o token).
- **`429`**: traz `Retry-After` com os segundos até a gravação mais antiga
  da janela expirar (abre uma vaga), e a `mensagem` diz o mesmo.
- **Aviso antecipado**: o servidor loga
  `rate limit do agente: N/teto gravações na última hora (80% do teto)` na
  gravação que cruza 80%, e `... recusado` a cada `429`. Ver com
  `docker compose logs app | grep "rate limit do agente"`.
- **Sem estado externo**: o contador vive na memória do container (um só),
  como o do formulário. Reiniciar o container zera — inofensivo.

**Mudar o teto sem rebuild**: `AGENTE_LIMITE_POR_HORA=<n>` no `.env` da VPS
e `docker compose up -d` (recria o container com o env novo; não precisa de
`build`). Valor ausente ou inválido → 600, com erro no log.

## Gerar e instalar o token

Na VPS, em `~/full-electric-site`:

```bash
openssl rand -hex 32                       # copie o resultado (64 caracteres)
nano .env                                  # API_TOKEN=<resultado>
docker compose up -d                       # variável de runtime: só recriar o container
```

Cole o mesmo valor no n8n (credencial do tipo Header Auth, ou
`{{ $env.API_TOKEN }}`). Use um token **diferente** do `CRON_SECRET`.

Trocar o token: gere outro, atualize o `.env`, `docker compose up -d`, atualize
o n8n. Entre um passo e outro o agente recebe `401` — faça fora do horário da
campanha ou aceite a perda de alguns minutos.

## LGPD — o que o agente precisa fazer

A rota grava um registro de consentimento `whatsapp_automacao` ao criar o
lead, com data, hora e versão da política. Isso só é verdade se, **na
conversa, antes de pedir os dados**, o agente:

1. se identificar como atendimento automatizado;
2. dizer para que os dados servem: retorno comercial da Full Electric sobre
   as motos (nada além disso) e, se a conversa ficar em aberto, até 3
   mensagens de retomada;
3. apontar a política: `https://fulleletric.unysystens.com.br/politica-de-privacidade`;
4. só chamar o `POST /api/agent/leads` depois de a pessoa concordar (um
   "pode sim" basta — registre a frase na `observacao`).

Sem concordância, a conversa segue no WhatsApp e **nada** é gravado. Pedido
para parar ("não me chame mais", "pare") → `POST` com `optOut: true` na
hora; pedido de exclusão dos dados → encaminhar à equipe, que exclui na
ficha (art. 18). Não mande na `observacao` nada além do necessário: sem
documentos, sem endereço completo, sem dados de pagamento.

## Testes com `curl`

Com `export API_TOKEN=...` e `URL=https://fulleletric.unysystens.com.br`:

```bash
# 1. Buscar por telefone (contato novo → 200 encontrado:false)
curl -sS "$URL/api/agent/leads?telefone=%2B5541988881253" \
  -H "Authorization: Bearer $API_TOKEN"

# 2. Criar/atualizar lead (201 na primeira vez, 200 depois)
curl -sS -X POST "$URL/api/agent/leads" \
  -H "Authorization: Bearer $API_TOKEN" -H "Content-Type: application/json" \
  -d '{"telefone":"+55 41 98888-1253","nome":"Maria Souza","modeloInteresse":"S60","uso":"Ir ao trabalho","origem":"meta-whatsapp","status":"CONTATADO","observacao":"Concordou em ser contatada. Quer test drive no sábado."}'

# 2b. VENDIDO → 403 status_reservado_ao_humano
curl -sS -X POST "$URL/api/agent/leads" \
  -H "Authorization: Bearer $API_TOKEN" -H "Content-Type: application/json" \
  -d '{"telefone":"+55 41 98888-1253","status":"VENDIDO"}'

# 3. Fila de follow-up
curl -sS "$URL/api/agent/followups" -H "Authorization: Bearer $API_TOKEN"

# 4. Marcar follow-up enviado (leadId da resposta do passo 2 ou 3)
curl -sS -X POST "$URL/api/agent/followups" \
  -H "Authorization: Bearer $API_TOKEN" -H "Content-Type: application/json" \
  -d '{"leadId":"<leadId>","etapa":1,"mensagem":"Oi Maria, tudo bem? Ficou alguma dúvida sobre a S60?"}'

# 5. Conversa inexistente → 200 com estado vazio
curl -sS "$URL/api/agent/conversas?telefone=%2B5541988881253" \
  -H "Authorization: Bearer $API_TOKEN"

# 6. Gravar histórico (substitui o array inteiro)
curl -sS -X POST "$URL/api/agent/conversas" \
  -H "Authorization: Bearer $API_TOKEN" -H "Content-Type: application/json" \
  -d '{"telefone":"+55 41 98888-1253","historico":[{"role":"user","content":"Quanto custa a S60?"},{"role":"assistant","content":"O valor eu consulto com a equipe e já te digo. Você pretende usar para trabalhar?"}]}'

# 7. Pausar por 120 minutos (humano assumiu)
curl -sS -X POST "$URL/api/agent/conversas" \
  -H "Authorization: Bearer $API_TOKEN" -H "Content-Type: application/json" \
  -d '{"telefone":"+55 41 98888-1253","pausarMinutos":120}'

# 8. Conferir: o GET agora devolve pausado:true
curl -sS "$URL/api/agent/conversas?telefone=%2B5541988881253" \
  -H "Authorization: Bearer $API_TOKEN"

# 9. Despausar
curl -sS -X POST "$URL/api/agent/conversas" \
  -H "Authorization: Bearer $API_TOKEN" -H "Content-Type: application/json" \
  -d '{"telefone":"+55 41 98888-1253","despausar":true}'
```

Depois do teste, exclua o lead de teste na ficha (`/admin/leads/<leadId>`).

## No admin

- `/admin/leads` — filtro "Origem" lista `meta-whatsapp`, `meta-c1`… tal
  como enviados.
- `/admin/leads/<id>` — notas `[agente] …` e `[follow-up n] …`; cartão
  "Consentimento LGPD" com o histórico; selo "Não contatar" e cartão de
  revogação (marcar/desfazer o `optOut`) desde 31/08/2026.
