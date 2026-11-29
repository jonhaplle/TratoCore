# Plano de fechamento — publicação Mercado Livre

Atualizado em 2026-11-29.

## Objetivo final

Foto/álbum TratoCap → cadastro de produto → análise → entrevista dinâmica → respostas persistidas → categoria e atributos oficiais → logística → validação oficial do Mercado Livre → revisão humana → clique explícito em Publicar → confirmação do MLB ID.

## Regras de segurança

- Não alterar `main` durante a implementação.
- Não fazer deploy sem autorização explícita.
- Não publicar anúncio real durante testes.
- Nunca inventar peso ou dimensões de embalagem.
- Nunca copiar dimensões de anúncios de terceiros.
- Nunca tratar falha de consulta à API como validação aprovada.
- A publicação real exige aprovação explícita e executa validação oficial antes do upload/criação.
- Preservar os campos confirmados pelo vendedor durante reanálises.

## Estado confirmado no PR #38

- [x] Branch baseada na main atual (0 commits atrás no último compare).
- [x] CI TratoCore tests aprovado.
- [x] CI TratoCore gallery checks aprovado.
- [x] Retomada das respostas persistidas na entrevista.
- [x] Mesclagem de respostas parciais.
- [x] Proteção de dados confirmados na reanálise legada.
- [x] Resolvedor comum de modalidade de envio.
- [x] Medidas reais exigidas somente quando ME2 está confirmado.
- [x] Bloqueio de prontidão quando a modalidade não pode ser confirmada.
- [x] Endpoint de pré-validação sem upload de fotos e sem criação do anúncio.
- [x] Pendências devolvidas à entrevista como perguntas obrigatórias.
- [x] Remoção da opção pública de ignorar a validação na publicação.
- [x] Testes automatizados para os fluxos alterados.

## Estado do ambiente Render (inspecionado em 2026-11-29)

- O serviço `TratoCore` está ativo em `https://tratocore.onrender.com`.
- O serviço está configurado para implantar automaticamente somente a branch `main`.
- Pull request previews estão desabilitados; portanto, o PR #38 não está disponível no Render de produção.
- O último deploy ativo observado é o commit `04ea72d7d1d80c46ec0277931d5345d2e64efa54` (merge do PR #36).
- Não há instância PostgreSQL criada dentro do workspace Render inspecionado; o serviço pode usar banco externo, mas isso ainda precisa ser confirmado sem expor credenciais.
- Nenhum deploy foi iniciado ou alterado nesta auditoria.

## Próxima prioridade — P0: validação real controlada

Objetivo: comprovar que o código conversa com a conta Mercado Livre e que o payload real é aceito, sem publicar. O teste precisa ser executado em ambiente que esteja rodando a branch do PR #38; a produção atual ainda roda `main`.

1. Confirmar token válido e identidade da conta via endpoint de perfil.
2. Selecionar um produto de teste que não esteja publicado.
3. Confirmar fotos selecionadas, título, descrição, preço e condição.
4. Consultar categoria folha, atributos e modalidade de envio reais.
5. Executar `/api/vendedor/anuncio/validar` sem publicar.
6. Registrar a resposta integral do ML, status HTTP, código e atributos pendentes.
7. Corrigir cada pendência retornada e repetir até a validação passar.
8. Confirmar que nenhum `POST /items` e nenhum upload de fotos foi executado durante o preflight.

### Execução local isolada (sem mexer na pasta atual)

No Windows/PowerShell, criar um worktree separado para a branch do PR. Isso preserva a pasta de trabalho atual:

```powershell
cd C:\TratoCore
git fetch origin fix/tratocore-publication-flow-complete
git worktree add ..\TratoCore-pr38 FETCH_HEAD
Copy-Item .env ..\TratoCore-pr38\.env
cd ..\TratoCore-pr38
npm ci
npm test
npm start
```

Não copiar `.env` para o Git, não compartilhar tokens e não executar `git add .env`.

Em outro PowerShell, chamar a entrevista do álbum de teste (o token é solicitado localmente e não deve ser colado no chat):

```powershell
$album = Read-Host "Nome exato do álbum de teste"
$token = Read-Host "Token local do dispositivo TratoCap"
$headers = @{ Authorization = "Bearer $token" }
$url = "http://localhost:3000/api/tratocap/interview/" + [uri]::EscapeDataString($album)
$result = Invoke-RestMethod -Method Get -Uri $url -Headers $headers
$result | ConvertTo-Json -Depth 20
```

A resposta deve mostrar `validacao_ml.available = true`. Se `valid = false`, a lista `missing`/perguntas é o próximo conjunto de informações a corrigir. Se `available = false`, corrigir primeiro token, OAuth, conexão do banco ou conectividade — não marcar o anúncio como pronto.

Critério de saída: validação real aprovada para um produto, sem publicação.

## P1: integração da tela TratoCap

### Contrato de API para a tela

- Abrir/retomar entrevista: `GET /api/tratocap/interview/:album`.
- Salvar respostas: `POST /api/tratocap/answers` com `{ album, respostas: [{ atributo_id, valor, opcao_id? }], observacao? }`.
- Autorização: `Authorization: Bearer <token-do-dispositivo>` (ou chave global de compatibilidade `TRATOCAP_SYNC_KEY`).
- Resposta da entrevista contém:
  - `perguntas`: perguntas originais mais exigências oficiais que a API do ML retornou.
  - `respostas_salvas`: valores previamente persistidos para preencher a tela.
  - `validacao_ml.available`: indica se a consulta ao ML foi executada.
  - `validacao_ml.valid`: resultado do preflight oficial.
  - `validacao_ml.missing`: atributos que ainda precisam ser respondidos, quando disponíveis.
  - `pronto_para_publicar`: só pode ser true se a revisão local estiver pronta e a validação oficial estiver disponível e válida.

- Confirmar que o aplicativo lê `respostas_salvas`, `validacao_ml`, `perguntas` e `pronto_para_publicar`.
- Garantir que respostas a atributos oficiais usam o mesmo formato de payload esperado pelo endpoint.
- Garantir que medidas de embalagem aparecem somente quando ME2 está confirmado.
- Garantir que indisponibilidade do ML aparece como bloqueio, não como sucesso.
- Testar fechar/reabrir a tela e confirmar que as respostas persistem.

Critério de saída: ciclo completo de entrevista retomável no aplicativo.

## P2: publicação controlada

Somente após P0 e P1:
- Mostrar resumo final do anúncio e atributos enviados.
- Exigir confirmação explícita do vendedor.
- Publicar um único produto autorizado.
- Confirmar MLB ID, permalink e status persistidos no TratoCore.
- Confirmar que reenvio não duplica anúncio.

## P3: endurecimento e encerramento

- Verificar tratamento de token expirado/401 e renovação OAuth.
- Verificar rate limit, indisponibilidade e mensagens de erro do ML.
- Verificar idempotência e recuperação se o ML criar o anúncio mas o banco falhar.
- Revisar logs sem expor token ou dados sensíveis.
- Executar regressão geral.
- Somente então solicitar revisão/merge do PR e planejar deploy.

## Ressalvas técnicas em aberto

- Os últimos commits de correção ainda não têm execução de CI visível; não marcar como aprovados até os workflows terminarem. Mesmo CI verde prova testes simulados e verificações de sintaxe, não prova acesso real à conta Mercado Livre.
- O caminho Vendedor agora converte pendências de GTIN em `EMPTY_GTIN_REASON` tanto quando o montador local detecta a falta quanto quando a validação oficial do ML retorna GTIN ausente. Foram adicionados testes de serviço para os dois caminhos; ainda aguardam execução no CI.
- A integração visual do aplicativo TratoCap não foi comprovada apenas pelos testes das rotas do TratoCore.
- O Render de produção ainda aponta para `main`; não testar o novo endpoint em produção antes de uma implantação aprovada.
- O fluxo de publicação real deve continuar bloqueado até P0/P1 passarem.

## Registro de execução

Cada etapa só deve ser marcada como concluída após evidência reproduzível: resultado de CI, resposta de API, teste automatizado ou confirmação do fluxo no aplicativo.
