# Problemas conhecidos de teste

Registro de falhas intermitentes **da suíte de testes** que não afetam o comportamento
em produção. Cada entrada descreve o sintoma, o que já foi feito e o que ainda falta
medir. Não marcar como resolvido enquanto a causa raiz não estiver demonstrada.

---

## 1. Timeout ocasional em `identificationVendedor.service.test.js`

**Status:** aberto — mitigado, **causa raiz NÃO resolvida**.

### Sintoma

Executando a suíte completa (`node --test --test-concurrency=1`), dois testes
ocasionalmente excedem o limite e são reportados como timeout:

```
✖ estado nunca é deduzido sem declaração do vendedor            (?)
✖ capacidade só aparece como hipótese quando não há evidência   (?)
```

Executando o arquivo isolado, os mesmos testes levam **250–650 ms** e passam
sempre.

| Contexto | Tempo observado |
|---|---|
| Isolado | 250–650 ms |
| Suíte completa, execução normal | 245–335 ms |
| Suíte completa, execução que falha | **> 30 000 ms** |

### Taxa observada

| Período | Execuções | Timeouts |
|---|---|---|
| Antes da mitigação A1 | ~6 | ~3 |
| Depois da mitigação A1 | 11 | **1** |

A mitigação **reduziu** a frequência, não a eliminou.

### Mitigação aplicada (A1)

`api/services/seller/identificationVendedor.service.test.js` deixou de vazar
diretórios temporários. Cada chamada a `sampleImage()` fazia
`fs.mkdtempSync(os.tmpdir()/tratocore-test-XXXX)` e nunca removia a pasta; foram
observados **636 diretórios** acumulados em `%TEMP%`.

Agora os diretórios são registrados e removidos em `test.after()`, com duas
verificações de segurança:

- o caminho precisa estar dentro de `os.tmpdir()`;
- o nome precisa começar com o prefixo exclusivo `tratocore-test-`.

Nenhuma limpeza global de `%TEMP%` é feita. Diretórios de outras origens (30 órfãos
antigos no momento da correção) foram preservados de propósito.

### Hipótese em aberto

**Cache frio do `%TEMP%`.** A execução que falhou foi a primeira após ~70 minutos de
inatividade; as seguintes, imediatamente após, passaram com 507/510.

Os testes fazem `mkdtempSync` + `writeFileSync` + leitura de imagem. Após inatividade
prolongada, o primeiro acesso ao `%TEMP%` pode ser ordens de magnitude mais lento.

**Esta hipótese NÃO foi medida.** Falta instrumentar:

- tempo de `fs.mkdtempSync` isolado, antes e depois de inatividade;
- contagem de entradas em `%TEMP%` no momento da execução;
- atividade de antivírus / indexador de disco durante a execução;
- CPU e memória no instante da falha.

### O que NÃO foi descartado

- interação entre arquivos de teste que substituem `Module._load`
  (já há mutex em `api/routes/__testIsolation.js`, e a combinação de todos os
  arquivos de rota + identificação passa);
- contenção de I/O por outros processos do sistema;
- outra parte do serviço `identificationVendedor` não coberta pela instrumentação.

### Impacto

**Nenhum em produção.** O código de produção não é exercitado por estes testes;
eles validam a heurística de identificação do vendedor em memória.

### Como conviver

- As suítes específicas C1/C2/C3/C1.1/C1.2/C1.3/C1.4 (**101 testes**) são
  determinísticas e passam sempre.
- Na suíte completa, o resultado esperado é **510 testes / 507 aprovados /
  3 falhas preexistentes**. Um timeout nos dois casos acima é este problema
  conhecido, não uma regressão nova.
- As 3 falhas preexistentes são:
  - `PRESERVAÇÃO: sincronização e upload não são tocados`
  - `USADO: embalagem entra na revisão mesmo sendo hidden na categoria`
  - `USADO: embalagem vem como sugestão confirmável, não como fato`

### Próximo passo, quando houver prioridade

Medir as quatro variáveis listadas acima numa execução que **falhe**, e só então
propor correção. Não aplicar `comIsolamento` nem aumentar timeout por tentativa.
