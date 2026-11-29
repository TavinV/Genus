# Tentativas reprovadas na verificação antifraude: plano

**Estado:** implementado. Os itens **[A CONFIRMAR]** seguem em aberto.

## 1. Ponto de partida

Quando a engine responde `liveness_failed`, a api do coletor grava a foto cifrada e um `.json` de metadados no volume `collector-fraudes` ([totem-contrato.md](totem-contrato.md) §4.1). Não há registro no banco, aviso nem tela.

## 2. Decisões

| Tema | Decisão |
|---|---|
| Quem vê a foto | `rh` e `admin`, dentro do escopo de estabelecimento. `gestor`, `colaborador`, `contador` e `super_admin` não |
| Quem registra a conclusão | `rh` e `admin` **[A CONFIRMAR]** (assumido: mesma regra de quem vê) |
| Aviso | Só no painel: alerta na visão geral e ponto de pendência no menu **[A CONFIRMAR]** (sem preferência declarada) |
| Retenção da foto | 30 dias, configurável. Base legal e prazo seguem **[A CONFIRMAR]** com o jurídico |
| Análise | `pendente` → `fraude_confirmada` ou `alarme_falso`, com nota |
| Uso na calibração | O parecer e a nota geram uma **sugestão** de limiar de vivacidade por aparelho (§7). Nada se aplica sozinho e a engine não muda |

## 3. Limites

- **Não há como saber quem tentou.** A engine reprova a vivacidade antes de extrair o embedding. O RH reconhece a pessoa pela foto, se conseguir.
- **Reprovação não prova fraude.** Luz ruim ou câmera fraca também reprovam. A tela diz "tentativa reprovada".
- **Nada muda nas marcações** (Portaria 671). Confirmar fraude não cria, edita nem marca batida.
- Fora deste plano: e-mail, push, contador `livenessFailed` do super_admin, tentativas não reconhecidas e envio das fotos analisadas à `/calibrate/liveness` da engine. Ela escolhe o meio do intervalo entre ataques e reais: num teste com notas inventadas, um único alarme falso de 0,78 levou a sugestão de 0,85 a 0,70.

## 4. Como o incidente chega ao RH

A api do RH lê o volume do coletor (**somente leitura**) e cria uma linha no banco `app` para cada `.json` novo.

| Alternativa | Por que não |
|---|---|
| Coletor grava no banco `app` | O papel dele é somente leitura (`default_transaction_read_only`) |
| Tabela nova no `arp` | Banco fiscal, só cresce: conflita com apagar biometria |
| Fila nova | A fila só transporta; ainda seria preciso varrer o disco para recuperar perdas |

Consequências: as fotos já gravadas aparecem sozinhas; coletor e api precisam dividir o mesmo disco (vale no Tier 1; separar VMs pede um adaptador S3); a api passa a usar a `MASTER_KEY` também para decifrar essas fotos.

## 5. Banco `app`: `rh.tentativas_reprovadas`

| Coluna | Tipo |
|---|---|
| `id`, `conta_id` | padrão |
| `estabelecimento_id`, `aparelho_id` | FK composta com `conta_id` |
| `sequencia_aparelho` | `BIGINT NOT NULL` |
| `capturada_em`, `recebida_em` | `TIMESTAMPTZ NOT NULL` |
| `nota_vivacidade` | `REAL NULL` |
| `limiar_vivacidade` | `REAL NULL`: limiar em vigor na reprovação; `NULL` só nas fotos antigas |
| `foto_chave`, `foto_sha256`, `foto_mime`, `foto_tamanho_bytes` | padrão de arquivo; único por (`conta_id`, `foto_chave`) |
| `foto_apagada_em` | `TIMESTAMPTZ NULL` |
| `status` | `pendente` · `fraude_confirmada` · `alarme_falso` |
| `decidida_por_id`, `decidida_em`, `nota_decisao` | preenchidos na análise |
| `criado_em`, `atualizado_em` | padrão |

A linha permanece depois que a foto é apagada. Prazo de guarda da linha **[A CONFIRMAR]**.

O limiar vem do `.json`, que ganha o campo `livenessThreshold`: o coletor grava o valor que enviou à engine, ou `null` se o aparelho usa o padrão. O indexador troca `null` por `ENGINE_DEFAULT_LIVENESS_THRESHOLD`, que precisa ser igual ao padrão da engine (0,85). Campo ausente é foto antiga, e esse dado não se recupera.

## 6. API (`apps/api`, módulo `rejected-attempts`, prefixo `/portal`)

| Rota | Efeito | Auditoria |
|---|---|---|
| `GET /rejected-attempts?establishmentId&deviceId&status&from&to&page&pageSize` | Lista, sem foto | |
| `GET /rejected-attempts/:id` | Detalhe | |
| `GET /rejected-attempts/:id/photo` | Decifra em memória, confere o SHA-256, `no-store` | `leitura_sensivel`, `rejected_attempt.photo_viewed` |
| `POST /rejected-attempts/:id/confirm` | `{ note? }` → `fraude_confirmada` | `rejected_attempt.confirmed` |
| `POST /rejected-attempts/:id/dismiss` | `{ note? }` → `alarme_falso` | `rejected_attempt.dismissed` |

- Erros: 404 fora do escopo; 409 `TENTATIVA_JA_ANALISADA`; 410 `FOTO_APAGADA`; 503 `MASTER_KEY_AUSENTE`.
- Falha de GCM nunca é silenciada: erro e log `critical`.
- A resposta não leva `foto_chave` nem `foto_sha256`.
- **Indexador:** roda na partida e a cada 60 s, junto de `startWorkers`. Insere com `ON CONFLICT DO NOTHING`; confere que o `tenantId` do `.json` é o da pasta e que aparelho e estabelecimento são da conta; o que não bate é ignorado com log só de ids (caso do aparelho fixo de dev); preenche `foto_apagada_em` quando o arquivo some.
- **Visão geral:** alerta com `target: 'tentativas'` e a contagem de pendentes, só para `rh` e `admin`.
- **Excluir aparelho** com tentativas: 409, como já ocorre com batidas.

## 7. Sugestão de limiar de vivacidade

Função pura em `apps/api/src/modules/devices/rules/liveness-suggestion.ts`. Usa só nota, limiar e parecer, por aparelho; não lê fotos, portanto continua valendo depois que elas são apagadas. Entram as tentativas analisadas com `recebida_em` posterior a `aparelhos.calibrado_em` (todas, se nunca calibrado), para a mesma evidência não baixar o limiar duas vezes.

**Ajuste manual.** O RH também pode digitar o limiar de vivacidade do aparelho no portal. Uma modal de confirmação avisa que o ideal é calibrar com pessoas e evitar ajustes manuais, e permite seguir. Rota `PUT /devices/:id/calibration/liveness-threshold` `{ livenessThreshold }` (0,50 a 0,95; `rh` e `admin`): grava só `limiar_vivacidade` e `calibrado_em`, zera `calibracao_origem_id`, responde 409 `CALIBRACAO_EM_ANDAMENTO` com sessão em aberto e audita `device.liveness_threshold_set_manually`.

**Qual regra reprovou** (com `s` = nota, `t` = limiar na hora). A engine aprova a vivacidade se `s >= limiar`; depois reprova imagem com cor de tela se `s < 1,2 × limiar`.

| Caso | Regra | `corte` (a foto só passaria com limiar até este valor) |
|---|---|---|
| `s < t` | Modelo | `s` (estimativa: a regra de cor ainda pode reprovar) |
| `s >= t` | Cor da tela | `s / 1,2` |
| `t` desconhecido, fraude | | `s` (o mais rígido) |
| `t` desconhecido, alarme falso | | fica fora |

**Cálculo** (`T` = limiar efetivo atual):

1. Piso `L` = o maior entre 0,50; `T − 0,05`; e o maior `corte` das fraudes confirmadas `+ 0,01`, arredondado para cima em 2 casas.
2. Alarmes liberáveis: `corte < T` e `corte`, arredondado para baixo em 2 casas, `>= L`.
3. Com menos de 5 liberáveis não há sugestão.
4. Sugestão = o menor `corte` liberável, arredondado para baixo.

Os arredondamentos usam tolerância de 0,000001: as colunas são `REAL`, e 0,82 volta do banco como 0,81999999.

A sugestão só baixa o limiar, no máximo 0,05 por vez. O passo máximo (0,05), o mínimo de casos (5) e a margem (0,01) são constantes **[A CONFIRMAR]**. O fator 1,2 copia o da engine ([recognize.py](../services/face-engine/app/api/routes/recognize.py)) e precisa mudar junto com ele.

Exemplo: `T` = 0,85, cinco alarmes falsos entre 0,80 e 0,84, fraudes em 0,40 e 0,62 → sugestão 0,80.

| Rota (`rh` e `admin`, escopo do aparelho) | Efeito |
|---|---|
| `GET /devices/:id/calibration/suggestion` | `{ currentThreshold, suggestedThreshold, reason, falseAlarms: { total, released }, confirmedFrauds: { total, stillBlocked }, ignoredWithoutThreshold }` |
| `POST /devices/:id/calibration/suggestion/apply` | `{ livenessThreshold }`. Recalcula no servidor e grava só `limiar_vivacidade` e `calibrado_em`; zera `calibracao_origem_id`. Auditoria `device.liveness_suggestion_applied`, com antes, depois e contagens |

- `reason` (quando `suggestedThreshold` é `null`): `insufficient_cases`, `limited_by_fraud` (fraudes confirmadas impedem liberar o suficiente) ou `at_minimum`.
- Erros: 409 `SUGESTAO_DESATUALIZADA` se o valor enviado não é o atual; 409 `CALIBRACAO_EM_ANDAMENTO` se há sessão `aguardando` ou `calculada`.
- Rota própria porque o `PUT .../calibration/settings` também fixa o limiar de reconhecimento e marca como aplicada uma sessão pendente.
- Portal: cartão na aba Calibração do totem com atual × sugerido, o efeito e "Aplicar sugestão", com confirmação que avisa: baixar o limiar pode liberar fraudes que nunca foram vistas.

## 8. Portal (`apps/portal`)

- Rota `/rh/tentativas`, item de menu "Tentativas reprovadas" com ponto de pendência (`attention`), permissão `['admin', 'rh']`.
- Abas Pendentes · Analisadas · Todas; filtro por estabelecimento, aparelho e período.
- Sem miniaturas: a foto só é pedida ao abrir o detalhe, para cada visualização auditada ser intencional.
- Detalhe: foto, aparelho, estabelecimento, horário no fuso do local, nota de vivacidade, "Confirmar fraude" e "Alarme falso". Foto apagada mostra o motivo.
- Contratos, endpoints e mocks; texto do totem passa a dizer o prazo de 30 dias.

## 9. Ordem de construção

| Passo | Entrega | Verificação |
|---|---|---|
| 1 | `packages/shared`: formato do arquivo cifrado e schema Zod dos metadados, usados pelos dois apps. Coletor passa a gravar `livenessThreshold`. **Publicar cedo:** cada foto gravada sem ele fica fora da sugestão | Testes do coletor seguem passando; limiar próprio e padrão gravados |
| 2 | Coletor: apaga `.jpg.enc` e `.json` com `receivedAt` (relógio do servidor) há mais de `FRAUD_RETENTION_DAYS` (30), na partida e uma vez por dia | Teste com `Clock` falso |
| 3 | Migration, trigger, Drizzle e glossário | `schema-rh.test.ts` |
| 4 | Indexador, módulo, auditoria e alerta | Integração: outra conta e outro estabelecimento dão 404; `gestor` e `super_admin` dão 403; reindexar não duplica |
| 5 | Volume nos dois `service.compose.yml` e no `docker-compose.easypanel.yml`, `FRAUD_FRAMES_DIR` na api, exemplos de `.env` | Subir com volume **vazio** e gravar uma foto |
| 6 | Tela, menu, alerta e texto do totem | Vitest e conferência no navegador |
| 7 | Sugestão de limiar: função pura, duas rotas e cartão na aba Calibração | Vitest por tabela (as duas regras, bordas de arredondamento, menos de 5 casos, fraude acima dos alarmes); integração dos 409 |
| 8 | Postman e docs: `security-lgpd.md` (§2, §4, §8), `totem-contrato.md` (§3.1, §4.1), `04-funcionalidades-rh.md` | `pnpm postman:test` |

## 10. Riscos

- **O primeiro deploy do passo 2 apaga de forma definitiva as fotos com mais de 30 dias.** Exportar antes, se alguma importar.
- **Dono do volume:** se a api montar o volume vazio antes do coletor, ele pode nascer de `root` e o coletor deixa de gravar. A pasta de montagem precisa existir nas duas imagens, com dono `node` (hoje o Dockerfile só prepara a pasta do próprio app).
- A api, mais exposta que o coletor, passa a alcançar biometria. A montagem somente leitura e a auditoria reduzem o risco, sem eliminá-lo.
- **A sugestão só enxerga o que foi reprovado.** Baixar o limiar pode aprovar fraudes que nunca apareceram, e uma boa foto de tela pode ser marcada como alarme falso. O mínimo de casos e o passo máximo limitam o efeito de um parecer errado.
- **O parecer não se desfaz** (409 `TENTATIVA_JA_ANALISADA`). Uma fraude confirmada por engano, com nota alta, trava a sugestão até a próxima calibração do aparelho. Permitir revisão auditada é decisão em aberto.
